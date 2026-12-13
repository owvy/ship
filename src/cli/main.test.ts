/* eslint-disable sonarjs/no-os-command-from-path -- these tests drive the git on PATH, as the CLI does */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EnvSource, EnvTarget } from '../env/plugin.js';
import type { Browser } from './browser.js';
import type { Context } from './context.js';

import { loadConfig, parseConfig, type ShipConfig } from '../config.js';
import { createGit } from '../io.js';
import { main } from './main.js';
import { stamped } from './skills.js';

const packageRoot = path.resolve(import.meta.dirname, '../..');
const repo = { root: '' };
const commands: string[] = [];
const signedOut = new Set<string>();
const environments: Readonly<Record<string, string>>[] = [];
const visited: { scale: number; url: string; viewport: { height: number; width: number } }[] = [];
const fakeBrowser: Browser = {
	close: async () => {},
	newPage: async ({ deviceScaleFactor, viewport }) => ({
		goto: async (url) => {
			visited.push({ scale: deviceScaleFactor, url, viewport });
			return url.includes('missing') ? { ok: () => false, status: () => 404 } : { ok: () => true, status: () => 200 };
		},
		locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
		// A sharp shot is over the 1 MB limit, so the command retakes it at normal density.
		screenshot: async () => new Uint8Array(deviceScaleFactor === 2 ? 1_500_000 : 1000),
	}),
};

function sh(...gitArguments: string[]): string {
	return execFileSync('git', gitArguments, { cwd: repo.root, encoding: 'utf8' }).trim();
}

function write(relative: string, content: string): void {
	mkdirSync(path.dirname(path.join(repo.root, relative)), { recursive: true });
	writeFileSync(path.join(repo.root, relative), content);
}

function commit(subject: string): void {
	sh('add', '-A');
	sh('commit', '--quiet', '-m', subject);
}

function context(): Context & { errors: string[]; output: string[] } {
	const output: string[] = [];
	const errors: string[] = [];
	const git = createGit(repo.root);
	return {
		ask: async () => null,
		confirm: async () => false,
		error: (text) => {
			errors.push(text);
		},
		errors,
		git,
		launchBrowser: async () => fakeBrowser,
		loadConfig: async () => loadConfig(repo.root, async () => git('remote', 'get-url', 'origin')),
		now: () => new Date('2026-12-13T10:20:30Z'),
		output,
		packageRoot,
		plugins: { exec: async () => '', fetch, readSecret: async () => '', rootDirectory: repo.root },
		print: (text) => {
			output.push(text);
		},
		rootDirectory: repo.root,
		runCommand: async (command, env = {}) => {
			commands.push(command);
			environments.push(env);
			return command.includes('fail') || signedOut.has(command) ? 3 : 0;
		},
	};
}

beforeEach(() => {
	process.env['GITHUB_REPOSITORY'] = 'acme/app';
	const parent = mkdtempSync(path.join(tmpdir(), 'owvy-ship-'));
	execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', path.join(parent, 'origin.git')]);
	repo.root = path.join(parent, 'app');
	execFileSync('git', ['init', '--quiet', '-b', 'main', repo.root]);
	sh('config', 'user.email', 'test@example.com');
	sh('config', 'user.name', 'Test');
	sh('remote', 'add', 'origin', path.join(parent, 'origin.git'));
	write(
		'owvy.config.ts',
		[
			'const config: { ship: Record<string, unknown> } = {',
			"\tship: { notify: { slack: {} }, environments: { app: { name: 'acme.app', notify: true, deploy: 'echo deploy' }, bad: { deploy: 'fail' }, prod: { dependsOn: ['app'], confirmByTyping: true, preflight: 'echo signed-in', beforeDeploy: 'echo check', deploy: { run: 'echo prod', env: { TOKEN: 'env:SHIP_TEST_TOKEN' } }, afterDeploy: 'fail verify', rollbackHint: 'vercel rollback' }, late: { preflight: 'fail login', beforeDeploy: 'echo long', deploy: 'echo late' }, hosted: { beforeDeploy: 'echo long', deploy: 'vercel deploy --prod' } } },",
			'};',
			'export default config;',
			'',
		].join('\n'),
	);
	commit('Start');
	sh('push', '--quiet', 'origin', 'main');
});

afterEach(() => {
	commands.length = 0;
	environments.length = 0;
	signedOut.clear();
	visited.length = 0;
	rmSync(path.dirname(repo.root), { force: true, recursive: true });
});

describe('owvy-ship', () => {
	it('prints help', async () => {
		const run = context();
		expect(await main(['--help'], run)).toBe(0);
		expect(run.output.join('')).toContain('owvy-ship changelog check');
	});

	it('refuses an unknown command', async () => {
		const run = context();
		expect(await main(['ship-it'], run)).toBe(1);
		expect(run.errors.join('')).toContain('Unknown command "ship-it"');
	});

	it('sets a repository up without overwriting anything', async () => {
		rmSync(path.join(repo.root, 'owvy.config.ts'));
		const run = context();
		expect([await main(['init'], run), ...run.errors]).toStrictEqual([0]);
		expect(readFileSync(path.join(repo.root, 'owvy.config.ts'), 'utf8')).toContain('defineConfig({');
		expect(readFileSync(path.join(repo.root, 'changelog/HISTORY.md'), 'utf8')).toContain('<!-- changelog:entries -->');
		expect(existsSync(path.join(repo.root, '.claude/skills/release-notes/SKILL.md'))).toBe(true);
		expect(await main(['init'], run)).toBe(0);
		expect(run.output.at(-6)).toContain('kept');
	});

	it("checks a pull request's fragment, other fragments and media", async () => {
		const run = context();
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Missing changelog/pending/7.md');

		write('changelog/pending/7.md', '- Added a page.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('changelog/pending/7.md is valid.');

		write('changelog/pending/6.md', '- Not mine.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('- changelog/pending/6.md');

		rmSync(path.join(repo.root, 'changelog/pending/6.md'));
		write('changelog/media/7/notes.txt', 'x');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain("changelog/media/7/ can't be posted:");
	});

	it('records deploys and reports what merged since', async () => {
		const run = context();
		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		expect(await main(['record', 'app'], run)).toBe(0);
		expect(sh('ls-remote', '--tags', 'origin')).toContain('refs/tags/deploy/app/2026-12-13-102030');

		write('page.txt', 'new');
		commit('Add a page (#12)');
		write('changelog/media/12/release.md', '# A new page\n- Open it from the menu\n');
		commit('Add release note (#13)');
		sh('push', '--quiet', 'origin', 'main');
		expect(await main(['pending', 'app', '--post'], run)).toBe(0);
		const printed = run.output.join('\n');
		expect(printed).toContain('2 pull requests merged since:');
		expect(printed).toContain('*A new page* #12');
		expect(printed).toContain('Add a page');

		const before = run.output.length;
		expect(await main(['pending', 'app', '--post', '--json'], run)).toBe(0);
		const report: unknown = JSON.parse(run.output.slice(before).join('\n'));
		expect(report).toMatchObject({
			post: { features: [{ files: [], number: 12 }] },
			pullRequests: [{ number: 13 }, { number: 12 }],
			site: { key: 'app', name: 'acme.app' },
		});
	});

	it('asks before announcing, and needs a recorded deploy', async () => {
		const run = context();
		expect(await main(['announce', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		await main(['record', 'app'], run);
		expect(await main(['announce', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('Not posted. (Pass --yes to post without asking.)');
	});

	it('saves a release screenshot, smaller when the sharp one is too big', async () => {
		const run = context();
		expect(await main(['screenshot', '7', '/dashboard/calendar', '--size', 'tablet'], run)).toBe(0);
		expect(visited).toStrictEqual([
			{ scale: 2, url: 'http://localhost:3000/dashboard/calendar', viewport: { height: 1024, width: 1180 } },
			{ scale: 1, url: 'http://localhost:3000/dashboard/calendar', viewport: { height: 1024, width: 1180 } },
		]);
		expect(readFileSync(path.join(repo.root, 'changelog/media/7/dashboard-calendar-tablet.png'))).toHaveLength(1000);

		expect(await main(['screenshot', '7', '/missing'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('http://localhost:3000/missing answered 404. Is the app running?');
	});

	it('refuses a fourth picture', async () => {
		for (const name of ['a.png', 'b.png', 'c.png']) {
			write(`changelog/media/7/${name}`, 'x');
		}

		const run = context();
		expect(await main(['screenshot', '7', '/'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('already has 3 pictures');
		expect(await main(['screenshot', '7', '/', '--name', 'a.png'], run)).toBe(0);
	});

	it('deploys a clean main, records it, and stops on a failed command', async () => {
		const run = context();
		write('dirty.txt', 'x');
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Commit or stash your changes first.');
		rmSync(path.join(repo.root, 'dirty.txt'));

		expect(await main(['deploy', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Stopped. Nothing was changed.');
		expect(commands).toStrictEqual([]);

		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(commands).toStrictEqual(['echo deploy']);
		expect(sh('tag', '--list', 'deploy/app/*')).toBe('deploy/app/2026-12-13-102030');
		expect(run.errors.join('\n')).toContain('No #release post this time: SLACK_BOT_TOKEN is not set.');

		expect(await main(['deploy', 'bad', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('`fail` exited with 3.');
		expect(sh('tag', '--list', 'deploy/bad/*')).toBe('');
	});

	it('runs preflight, reads secrets and asks before the long checks, then deploys dependsOn and verifies', async () => {
		const run = context();
		expect(await main(['deploy', 'late', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Stopped before anything changed: `fail login` exited with 3 (above).');
		expect(commands).toStrictEqual(['fail login']);

		commands.length = 0;
		delete process.env['SHIP_TEST_TOKEN'];
		expect(await main(['deploy', 'prod', '--confirm', 'prod'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Stopped before anything changed: TOKEN');
		expect(commands).toStrictEqual(['echo signed-in']);

		process.env['SHIP_TEST_TOKEN'] = 's3cret';
		expect(await main(['deploy', 'prod', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('pass --confirm prod');
		expect(commands).toStrictEqual(['echo signed-in', 'echo signed-in']);
		expect(sh('tag', '--list')).toBe('');

		commands.length = 0;
		expect(await main(['deploy', 'prod', '--confirm', 'prod'], run)).toBe(1);
		delete process.env['SHIP_TEST_TOKEN'];
		expect(commands).toStrictEqual(['echo signed-in', 'echo check', 'echo deploy', 'echo prod', 'fail verify']);
		expect(environments.at(-2)).toStrictEqual({ TOKEN: 's3cret' });
		expect(sh('tag', '--list').split('\n')).toStrictEqual([
			'deploy/app/2026-12-13-102030',
			'deploy/prod/2026-12-13-102030',
		]);
		expect(run.errors.at(-1)).toBe('!! prod is LIVE, but `fail verify` exited with 3. To undo it: vercel rollback');
		expect([...run.output, ...run.errors].join('\n')).not.toContain('s3cret');
	});

	it('checks, syncs and pulls environment variables through plugins', async () => {
		const written: string[] = [];
		const source: EnvSource = {
			describe: () => 'vault/Live',
			name: 'Vault',
			read: async () =>
				new Map([
					['A', 'a'],
					['B', 'b value'],
				]),
		};
		const target: EnvTarget = {
			create: async (_context, values) => {
				written.push(...values.map(({ variable }) => `create ${variable.key}`));
			},
			list: async () => [
				{ id: 'b1', key: 'B', lockedBecause: null },
				{ id: 'o1', key: 'OLD', lockedBecause: null },
			],
			name: 'Host',
			update: async (_context, values) => {
				written.push(...values.map(({ id, variable }) => `update ${variable.key} ${id ?? ''}`));
			},
		};
		const config = (required: boolean): ShipConfig =>
			parseConfig(
				{
					environments: { app: { env: source, syncEnv: target }, local: { env: source } },
					envVariables: { C: { required } },
				},
				'acme/app',
			);
		const run = { ...context(), loadConfig: async () => config(true) };
		expect(await main(['env', 'check', 'app'], run)).toBe(1);
		expect(run.output.join('\n')).toContain('Not in vault/Live:\n  C REQUIRED');

		const optional = { ...context(), loadConfig: async () => config(false) };
		expect(await main(['env', 'check', 'app'], optional)).toBe(0);
		expect(await main(['env', 'sync', 'app'], optional)).toBe(1);
		expect(written).toStrictEqual([]);
		expect(await main(['env', 'sync', 'app', '--yes'], optional)).toBe(0);
		expect(written).toStrictEqual(['create A', 'update B b1']);
		expect(optional.output.join('\n')).toContain('In Host but not in Vault (never deleted):\n  OLD');
		expect(optional.output.join('\n')).not.toContain('b value');

		expect(await main(['env', 'sync', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('local has nowhere to sync to');
		expect(await main(['env', 'check', 'nowhere'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('Unknown environment "nowhere"');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('.env.local is not ignored by git');
		write('.gitignore', '.env.local\n');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(0);
		expect(readFileSync(path.join(repo.root, '.env.local'), 'utf8')).toContain('B="b value"');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('already exists');
	});

	it('checks the sign-in of the CLIs the commands use before anything else', async () => {
		const run = context();
		signedOut.add('vercel whoami');
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			"Stopped before anything changed: the Vercel CLI isn't signed in. Run `vercel login`, then deploy again.",
		);
		expect(commands).toStrictEqual(['vercel whoami']);

		signedOut.clear();
		commands.length = 0;
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(0);
		expect(commands).toStrictEqual(['vercel whoami', 'echo long', 'vercel deploy --prod']);
	});

	it('installs the agent skills, updates stale ones, and keeps hand edits', async () => {
		const run = context();
		expect(await main(['skills'], run)).toBe(0);
		for (const folder of ['.claude', '.agents']) {
			for (const skill of ['release-notes', 'release-screenshots', 'ship-deploy']) {
				expect(readFileSync(path.join(repo.root, folder, 'skills', skill, 'SKILL.md'), 'utf8')).toMatch(
					/<!-- @owvy\/ship \S+ [\da-f]{12} -->\n$/,
				);
			}
		}

		expect(await main(['skills', '--check'], run)).toBe(0);

		// An older version of the package installed a different text.
		write('.claude/skills/ship-deploy/SKILL.md', stamped('# Old text\n', '0.0.1'));
		// Someone edited this one by hand.
		const notes = path.join(repo.root, '.claude/skills/release-notes/SKILL.md');
		writeFileSync(notes, readFileSync(notes, 'utf8').replace('# Release notes', '# Our release notes'));

		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.errors.at(-1)).toMatch(
			/1 agent skill is from @owvy\/ship 0\.0\.1, older than this .*npx owvy-ship skills/,
		);
		expect(await main(['skills', '--check'], run)).toBe(1);

		expect(await main(['skills'], run)).toBe(0);
		expect(run.output).toContain('  updated  .claude/skills/ship-deploy/SKILL.md');
		expect(run.output).toContain(
			'  kept     .claude/skills/release-notes/SKILL.md (edited by hand; --force replaces it)',
		);
		expect(readFileSync(notes, 'utf8')).toContain('# Our release notes');

		expect(await main(['skills', '--force'], run)).toBe(0);
		expect(readFileSync(notes, 'utf8')).not.toContain('# Our release notes');
	});
});
