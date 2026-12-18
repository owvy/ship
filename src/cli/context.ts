import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { PluginContext } from '../keys/plugin.js';

import { loadConfig, type ShipConfig } from '../config/config.js';
import { createGit, type Git } from '../lib/git.js';
import { type Env, maskCommands, readSecret } from '../lib/secrets.js';
import {
	askInTerminal,
	chooseInTerminal,
	type CommandResult,
	confirmInTerminal,
	runInTerminal,
	waitInTerminal,
} from './terminal.js';

/** One answer to pick in `Context.choose`: what it shows, and what it gives back. */
export interface Choice<Value extends string> {
	/** A few grey words beside it. */
	readonly hint?: string;
	readonly label: string;
	readonly value: Value;
}

/** Everything a command touches outside itself; tests pass their own. */
export interface Context {
	/** Asks for a typed answer; null when there is no terminal to ask in. */
	readonly ask: (question: string) => Promise<string | null>;
	/**
	 * Asks to pick one of `choices` with the arrow keys; null when there is no
	 * terminal to ask in. Stops the command when the person presses Ctrl-C or Esc.
	 */
	readonly choose: <Value extends string>(question: string, choices: readonly Choice<Value>[]) => Promise<Value | null>;
	/** Asks a yes/no question; false when there is no terminal to ask in. */
	readonly confirm: (question: string) => Promise<boolean>;
	readonly error: (text: string) => void;
	readonly git: Git;
	readonly loadConfig: () => Promise<ShipConfig>;
	/** Hides a secret value in later CI logs (GitHub Actions); does nothing elsewhere. */
	readonly mask: (value: string) => void;
	readonly now: () => Date;
	/** What keys and syncKeysTo plugins get; also how commands read secrets, run programs and fetch. */
	readonly plugins: PluginContext;
	/** Where this package is installed, for its templates. */
	readonly packageRoot: string;
	readonly print: (text: string) => void;
	readonly rootDirectory: string;
	/**
	 * Runs a shell command in the repository with this terminal, adding `env`
	 * to its environment; resolves to its exit code.
	 */
	readonly runCommand: (command: string, env?: Readonly<Record<string, string>>) => Promise<number>;
	/** `runCommand`, which also resolves to the end of what the command printed, still shown as it comes. */
	readonly runAndKeep: (command: string, env?: Readonly<Record<string, string>>) => Promise<CommandResult>;
	/** Runs `work` while a spinner shows `label` in a terminal; elsewhere (CI) it only runs it. */
	readonly waitFor: <Result>(label: string, work: () => Promise<Result>) => Promise<Result>;
}

const run = promisify(execFile);

/** The real context: this process's terminal, environment and the repository at `rootDirectory`. */
export function processContext(rootDirectory: string, packageRoot: string, env: Env = process.env): Context {
	const git = createGit(rootDirectory);
	const mask = (value: string): void => {
		const commands = maskCommands(value, env);
		if (commands !== '') {
			process.stdout.write(commands);
		}
	};

	return {
		ask: askInTerminal,
		choose: chooseInTerminal,
		confirm: confirmInTerminal,
		error: (text) => process.stderr.write(`${text}\n`),
		git,
		loadConfig: async () =>
			loadConfig(rootDirectory, { env, originUrl: async () => git('remote', 'get-url', 'origin') }),
		mask,
		now: () => new Date(),
		packageRoot,
		plugins: {
			env,
			exec: async (command, commandArguments) =>
				(await run(command, [...commandArguments], { cwd: rootDirectory, env, maxBuffer: 10_000_000 })).stdout,
			fetch: globalThis.fetch,
			readSecret: async (reference) => {
				const value = await readSecret(reference, env);
				mask(value);
				return value;
			},
			rootDirectory,
		},
		print: (text) => process.stdout.write(`${text}\n`),
		rootDirectory,
		runAndKeep: async (command, extra = {}) =>
			runInTerminal(command, { cwd: rootDirectory, env: { ...env, ...extra }, keep: true }),
		runCommand: async (command, extra = {}) =>
			(await runInTerminal(command, { cwd: rootDirectory, env: { ...env, ...extra } })).exitCode,
		waitFor: waitInTerminal,
	};
}
