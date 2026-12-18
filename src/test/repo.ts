/* eslint-disable sonarjs/no-os-command-from-path -- these tests drive the git on PATH, as the CLI does */
// A real git repository with an origin, a ship.config.ts and a Context that
// records the commands it would run, for tests that drive the CLI.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Context } from '../cli/context.js';
import type { KeyOptions } from '../keys/plugin.js';

import { loadConfig, parseConfig, type ShipOptions } from '../config/config.js';
import { type Keys, makeKeys } from '../keys/keys.js';
import { createGit } from '../lib/git.js';
import { type Env, readSecret } from '../lib/secrets.js';

/** A Context that keeps what it printed. */
type TestRun = Context & { readonly errors: string[]; readonly output: string[]; readonly waits: string[] };

/** What a test may change about its run. */
interface RunOptions {
	/** The environment variables ship sees; GITHUB_REPOSITORY is acme/app unless given. */
	readonly env?: Env;
	/** Answers network calls; the default fails, so no test reaches the network by accident. */
	readonly fetch?: typeof fetch;
	readonly now?: Date;
	/**
	 * Replaces what ship.config.ts says, for options a file in the test
	 * repository can't import, such as `reportTo: [slack()]`.
	 */
	readonly config?: ShipOptions;
}

/** The test repository of the running test, and what its commands did. */
export interface TestRepo {
	/** Each shell command a run ran, in order. */
	readonly commands: string[];
	/** The extra environment of each command, in the same order. */
	readonly environments: Readonly<Record<string, string>>[];
	/** Commands that answer "not installed" (127). */
	readonly notInstalled: Set<string>;
	/** Commands that fail as a signed-out CLI would (3). */
	readonly signedOut: Set<string>;
	readonly commit: (subject: string) => void;
	readonly context: (options?: RunOptions) => TestRun;
	readonly root: () => string;
	readonly sh: (...gitArguments: string[]) => string;
	readonly write: (relative: string, content: string) => void;
}

const packageRoot = path.resolve(import.meta.dirname, '../..');

/** The ship.config.ts every test starts with: one environment for each case. */
const startingConfig = [
	'const config: Record<string, unknown> = {',
	"\twarnWhenChanged: ['db/migrations/**', 'vercel.json'], environments: { app: { url: 'https://acme.app', deploy: 'echo deploy' }, bad: { deploy: 'fail' }, prod: { dependsOn: ['app'], confirmByTyping: true, beforeDeploy: 'echo check', deploy: { run: 'echo prod', env: { TOKEN: 'env:SHIP_TEST_TOKEN' } }, afterDeploy: 'fail verify', rollbackHint: 'vercel rollback' }, hosted: { beforeDeploy: 'echo long', deploy: 'vercel deploy --prod' }, loud: { deploy: 'fail loudly' }, paused: { disabled: 'Neon migration until Friday', deploy: 'echo paused' }, after: { dependsOn: ['paused'], deploy: 'echo after' }, preview: { anyBranch: true, deploy: 'echo preview' }, late: { dependsOn: ['preview'], deploy: 'echo late' } },",
	'};',
	'export default config;',
	'',
].join('\n');

/** The address a fetch call asks for. */
export const requestUrl = (input: Request | string | URL): string =>
	input instanceof Request ? input.url : input.toString();

const noNetwork: typeof fetch = async (input) => {
	throw new Error(`No network in tests: ${requestUrl(input)}`);
};

/** Sets up a fresh repository before each test of the file and removes it after. */
export function useTestRepo(): TestRepo {
	const state = { root: '' };
	const commands: string[] = [];
	const environments: Readonly<Record<string, string>>[] = [];
	const signedOut = new Set<string>();
	const notInstalled = new Set<string>();
	const sh = (...gitArguments: string[]): string =>
		execFileSync('git', gitArguments, { cwd: state.root, encoding: 'utf8' }).trim();
	const write = (relative: string, content: string): void => {
		mkdirSync(path.dirname(path.join(state.root, relative)), { recursive: true });
		writeFileSync(path.join(state.root, relative), content);
	};

	const commit = (subject: string): void => {
		sh('add', '-A');
		sh('commit', '--quiet', '-m', subject);
	};

	const context = (options: RunOptions = {}): TestRun => {
		const output: string[] = [];
		const errors: string[] = [];
		const waits: string[] = [];
		const root = state.root;
		const env = { GITHUB_REPOSITORY: 'acme/app', ...options.env };
		const git = createGit(root);
		return {
			ask: async () => null,
			choose: async () => null,
			confirm: async () => false,
			error: (text) => {
				errors.push(text);
			},
			errors,
			git,
			loadConfig: async () =>
				options.config === undefined
					? loadConfig(root, { env, originUrl: async () => git('remote', 'get-url', 'origin') })
					: parseConfig(options.config, 'acme/app'),
			mask: () => {},
			now: () => options.now ?? new Date('2026-12-13T10:20:30Z'),
			output,
			packageRoot,
			plugins: {
				env,
				exec: async () => '',
				fetch: options.fetch ?? noNetwork,
				readSecret: async (reference) => readSecret(reference, env),
				rootDirectory: root,
			},
			print: (text) => {
				output.push(text);
			},
			rootDirectory: root,
			runAndKeep: async (command, extra = {}) => {
				commands.push(command);
				environments.push(extra);
				// `echo` prints what follows it; any other command prints nothing.
				const printed = command.startsWith('echo ') ? `working\n${command.slice(5)}\n` : '';
				return { exitCode: command.includes('fail') ? 3 : 0, output: printed };
			},
			runCommand: async (command, extra = {}) => {
				commands.push(command);
				environments.push(extra);
				if (notInstalled.has(command)) {
					return 127;
				}

				return command.includes('fail') || signedOut.has(command) ? 3 : 0;
			},
			waitFor: async (label, work) => {
				waits.push(label);
				return work();
			},
			waits,
		};
	};

	beforeEach(() => {
		const parent = mkdtempSync(path.join(tmpdir(), 'owvy-ship-'));
		execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', path.join(parent, 'origin.git')]);
		state.root = path.join(parent, 'app');
		execFileSync('git', ['init', '--quiet', '-b', 'main', state.root]);
		sh('config', 'user.email', 'test@example.com');
		sh('config', 'user.name', 'Test');
		sh('remote', 'add', 'origin', path.join(parent, 'origin.git'));
		write('ship.config.ts', startingConfig);
		commit('Start');
		sh('push', '--quiet', 'origin', 'main');
	});

	afterEach(() => {
		commands.length = 0;
		environments.length = 0;
		signedOut.clear();
		notInstalled.clear();
		rmSync(path.dirname(state.root), { force: true, recursive: true });
	});

	return {
		commands,
		commit,
		context,
		environments,
		notInstalled,
		root: () => state.root,
		sh,
		signedOut,
		write,
	};
}

/** Keys kept in a fake vault with the places `app` and `local`: `values` in each. */
export function vaultKeys<Key extends string>(
	keys: Record<Key, KeyOptions<'app' | 'local'>>,
	values: ReadonlyMap<string, string>,
): Keys<Key, 'app' | 'local'> {
	return makeKeys({
		describe: (place) => `vault/${place}`,
		keys,
		name: 'Vault',
		places: ['app', 'local'],
		problem: () => null,
		read: async () => new Map([...values].filter(([key]) => Object.hasOwn(keys, key))),
	});
}
