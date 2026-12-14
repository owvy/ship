/* eslint-disable sonarjs/no-os-command-from-path -- these tests drive the git on PATH, as the CLI does */
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EnvTarget, KeyOptions } from '../env/plugin.js';
import type { Browser } from './browser.js';
import type { Context } from './context.js';

import { loadConfig, parseConfig, type ShipConfig } from '../config.js';
import { type Keys, makeKeys } from '../env/keys.js';
import { createGit } from '../io.js';
import { buildChangelog } from './changelog.js';
import { main } from './main.js';

const packageRoot = path.resolve(import.meta.dirname, '../..');
const repo = { root: '' };
const commands: string[] = [];
const signedOut = new Set<string>();
const notInstalled = new Set<string>();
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
			if (notInstalled.has(command)) {
				return 127;
			}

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
		'ship.config.ts',
		[
			'const config: Record<string, unknown> = {',
			"\tnotify: { slack: {} }, warnWhenChanged: ['db/migrations/**', 'vercel.json'], environments: { app: { url: 'https://acme.app', notify: true, deploy: 'echo deploy' }, bad: { deploy: 'fail' }, prod: { dependsOn: ['app'], confirmByTyping: true, beforeDeploy: 'echo check', deploy: { run: 'echo prod', env: { TOKEN: 'env:SHIP_TEST_TOKEN' } }, afterDeploy: 'fail verify', rollbackHint: 'vercel rollback' }, hosted: { beforeDeploy: 'echo long', deploy: 'vercel deploy --prod' }, loud: { notify: true, deploy: 'fail loudly' }, paused: { disabled: 'Neon migration until Friday', deploy: 'echo paused' }, after: { dependsOn: ['paused'], deploy: 'echo after' }, preview: { anyBranch: true, deploy: 'echo preview' }, late: { dependsOn: ['preview'], deploy: 'echo late' } },",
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
	notInstalled.clear();
	visited.length = 0;
	rmSync(path.dirname(repo.root), { force: true, recursive: true });
});

/** Keys kept in a fake vault with the places `app` and `local`: `values` in each. */
function vaultKeys<Key extends string>(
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
		rmSync(path.join(repo.root, 'ship.config.ts'));
		const run = context();
		expect([await main(['init'], run), ...run.errors]).toStrictEqual([0]);
		expect(readFileSync(path.join(repo.root, 'ship.config.ts'), 'utf8')).toContain('defineConfig({');
		expect(readFileSync(path.join(repo.root, 'changelog/HISTORY.md'), 'utf8')).toContain('<!-- changelog:entries -->');
		expect(run.output.join('\n')).toContain('"prepare": "skills sync -y"');
		expect(await main(['init'], run)).toBe(0);
		expect(run.output.filter((line) => line.startsWith('  kept'))).toHaveLength(4);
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

	it('refuses changelog files that link outside the repository', async () => {
		const run = context();
		const outside = path.join(path.dirname(repo.root), 'id_ed25519');
		writeFileSync(outside, 'PRIVATE KEY');
		write('changelog/pending/7.md', '- Added a page.\n');
		mkdirSync(path.join(repo.root, 'changelog/media/7'), { recursive: true });
		symlinkSync(outside, path.join(repo.root, 'changelog/media/7/shot.png'));
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('- shot.png is a link to something outside the repository');

		rmSync(path.join(repo.root, 'changelog/media/7'), { recursive: true });
		symlinkSync(path.dirname(repo.root), path.join(repo.root, 'changelog/media/7'));
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('- changelog/media/7 is a link to something outside the repository');

		rmSync(path.join(repo.root, 'changelog/pending/7.md'));
		symlinkSync(outside, path.join(repo.root, 'changelog/pending/7.md'));
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'changelog/pending/7.md is a link to something outside the repository; commit the file itself.',
		);
		await expect(
			buildChangelog(run, ['7'], async () => ({ merged: true, mergedAt: null, title: 'x' })),
		).rejects.toThrow('is a link to something outside the repository');
	});

	it('records deploys and reports what merged since', async () => {
		const run = context();
		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		expect(await main(['record', 'app'], run)).toBe(0);
		expect(sh('ls-remote', '--tags', 'origin')).toContain('refs/tags/deploy/app/2026-12-13-102030');

		write('page.txt', 'new');
		write('db/migrations/0002_add.sql', 'ALTER TABLE pets ADD notes text;');
		commit('Add a page (#12)');
		write('changelog/media/12/release.md', '# A new page\n- Open it from the menu\n');
		commit('Add release note (#13)');
		sh('push', '--quiet', 'origin', 'main');
		expect(await main(['pending', 'app', '--preview'], run)).toBe(0);
		const printed = run.output.join('\n');
		expect(printed).toContain('2 pull requests merged since:');
		expect(printed).toContain('*A new page* #12');
		expect(printed).toContain('Add a page');
		expect(printed).toContain(
			'!! 1 file from warnWhenChanged changed since the last deploy:\n  db/migrations/0002_add.sql\n',
		);

		const before = run.output.length;
		expect(await main(['pending', 'app', '--preview', '--json'], run)).toBe(0);
		const report: unknown = JSON.parse(run.output.slice(before).join('\n'));
		expect(report).toMatchObject({
			post: { features: [{ files: [], number: 12 }] },
			pullRequests: [{ number: 13 }, { number: 12 }],
			site: { key: 'app', name: 'acme.app' },
		});
	});

	it('asks before announcing, and needs a recorded deploy', async () => {
		const run = context();
		expect(await main(['notify', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		await main(['record', 'app'], run);
		expect(await main(['notify', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('Not posted. (Pass --yes to post without asking.)');
	});

	it('tells Slack a deploy failed, naming the environment and the commit', async () => {
		const sent: { body: string; url: string }[] = [];
		vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test');
		vi.stubGlobal('fetch', async (url: string, init: { body: URLSearchParams }) => {
			sent.push({ body: init.body.get('text') ?? '', url });
			return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
		});
		const run = context();
		expect(await main(['notify', 'app', '--failed-at', 'prod'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('--failed-at and --commit go with --failed: owvy-ship notify app --failed <reason>');
		expect(await main(['notify', 'app', '--failed', 'smoke test failed', '--failed-at', 'prod'], run)).toBe(0);
		expect(sent.map(({ url }) => url)).toStrictEqual(['https://slack.com/api/chat.postMessage']);
		expect(sent[0]?.body).toContain('smoke test failed');
		expect(run.output.at(-1)).toBe('Told #release the deploy failed.');
	});

	it('posts the release once live, and one line when a deploy fails', async () => {
		const texts: string[] = [];
		vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test');
		vi.stubGlobal('fetch', async (_url: string, init: { body: URLSearchParams }) => {
			texts.push(init.body.get('text') ?? '');
			return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
		});
		const run = context();
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(run.output).toContain('Posted the release to #release.');
		expect(texts).toHaveLength(1);

		expect(await main(['deploy', 'loud', '--yes'], run)).toBe(1);
		expect(texts.at(-1)).toContain('fail loudly');

		vi.stubGlobal('fetch', async () => new Response('{"ok":false,"error":"channel_not_found"}'));
		expect(await main(['deploy', 'loud', '--yes'], run)).toBe(1);
		expect(run.errors.join('\n')).toContain('!! Could not tell #release the deploy failed: ');
		const later = { ...context(), now: () => new Date('2026-12-13T11:00:00Z') };
		expect(await main(['deploy', 'app', '--yes'], later)).toBe(0);
		expect(later.errors.at(-1)).toContain('!! acme.app is live, but the #release post failed: ');
	});

	it('builds HISTORY.md from merged fragments and keeps open ones', async () => {
		vi.stubEnv('GITHUB_TOKEN', 'test-token');
		const run = context();
		const pulls = async (_repository: string, number: number) => ({
			merged: number !== 9,
			mergedAt: number === 9 ? null : '2026-12-01T10:00:00Z',
			title: `Change ${number}`,
		});
		expect(await main(['init'], run)).toBe(0);
		await buildChangelog(run, [], pulls);
		expect(run.output.at(-1)).toBe('No pending changelog fragments.');

		write('changelog/pending/8.md', '- Added a page.\n');
		write('changelog/pending/9.md', '- Still open.\n');
		await expect(buildChangelog(run, ['7'], pulls)).rejects.toThrow('No fragment in changelog/pending/ for #7.');
		await expect(buildChangelog(run, ['--all'], pulls)).rejects.toThrow('Unknown flag --all. It takes: --dry-run.');
		await expect(buildChangelog(run, ['latest'], pulls)).rejects.toThrow('Usage: owvy-ship changelog build');
		await buildChangelog(run, ['--dry-run'], pulls);
		expect(run.output.slice(-3)).toStrictEqual([
			'Skipped #9: not merged.',
			'Recorded #8.',
			'Dry run: no files changed.',
		]);
		expect(existsSync(path.join(repo.root, 'changelog/pending/8.md'))).toBe(true);

		await buildChangelog(run, [], pulls);
		const history = readFileSync(path.join(repo.root, 'changelog/HISTORY.md'), 'utf8');
		expect(history).toContain('## 2026-12-01\n\n### [Change 8](https://github.com/acme/app/pull/8)\n\n- Added a page.');
		expect(existsSync(path.join(repo.root, 'changelog/pending/8.md'))).toBe(false);
		expect(existsSync(path.join(repo.root, 'changelog/pending/9.md'))).toBe(true);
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

	it('refuses file names and git revisions that could reach outside what they name', async () => {
		const run = context();
		expect(await main(['screenshot', '7', '/', '--name', '../../outside.png'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('--name must be a file name ending in .png');
		expect(await main(['record', 'app', '-q'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Unknown flag -q. This command takes no flags.');
		expect(await main(['record', 'app', '--', '-q'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('The commit must be a commit, branch or tag, not "-q".');
		write('changelog/pending/7.md', '- Added a page.\n');
		expect(await main(['changelog', 'check', '7', '--', '--output=/tmp/owvy-ship-test'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('The base must be a commit, branch or tag, not "--output=/tmp/owvy-ship-test".');
		expect(await main(['changelog', 'check', '7', 'HEAD', '--', '-p'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('The head must be a commit, branch or tag, not "-p".');
		expect(await main(['notify', 'app', '--failed', 'x', '--commit', '-p'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('--commit needs a value.');
		expect(await main(['notify', 'app', '--failed', 'x', '--commit=-p'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('--commit must be a commit, branch or tag, not "-p".');
		expect(await main(['pending', 'app', '--preveiw'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Unknown flag --preveiw. Did you mean --preview? It takes: --preview, --json.');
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

	it('deploys an anyBranch environment from another branch, and nothing that depends on main', async () => {
		const run = context();
		sh('switch', '--quiet', '-c', 'try-it');
		write('page.txt', 'new');
		commit('Try a page');

		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe("Switch to main first.\nmain doesn't match origin/main: pull or push first.");
		expect(await main(['deploy', 'late', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Switch to main first.');

		write('dirty.txt', 'x');
		expect(await main(['deploy', 'preview', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Commit or stash your changes first.');
		rmSync(path.join(repo.root, 'dirty.txt'));

		expect(await main(['deploy', 'preview', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).not.toContain('It would stop at once');
		expect(await main(['deploy', 'preview', '--yes'], run)).toBe(0);
		expect(commands).toStrictEqual(['echo preview']);
		expect(sh('tag', '--list', 'deploy/preview/*')).toBe('deploy/preview/2026-12-13-102030');
	});

	it('reads secrets and asks before the long checks, then deploys dependsOn and verifies', async () => {
		const run = context();
		delete process.env['SHIP_TEST_TOKEN'];
		expect(await main(['deploy', 'prod', '--confirm', 'prod'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Stopped before anything changed: TOKEN');
		expect(commands).toStrictEqual([]);

		process.env['SHIP_TEST_TOKEN'] = 's3cret';
		expect(await main(['deploy', 'prod', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('pass --confirm prod');
		expect(commands).toStrictEqual([]);
		expect(sh('tag', '--list')).toBe('');

		commands.length = 0;
		expect(await main(['deploy', 'prod', '--confirm', 'prod'], run)).toBe(1);
		delete process.env['SHIP_TEST_TOKEN'];
		expect(commands).toStrictEqual(['echo check', 'echo deploy', 'echo prod', 'fail verify']);
		expect(environments.at(-2)).toStrictEqual({ TOKEN: 's3cret' });
		expect(sh('tag', '--list').split('\n')).toStrictEqual([
			'deploy/app/2026-12-13-102030',
			'deploy/prod/2026-12-13-102030',
		]);
		expect(run.errors.at(-1)).toBe('!! prod is LIVE, but `fail verify` exited with 3. To undo it: vercel rollback');
		expect([...run.output, ...run.errors].join('\n')).not.toContain('s3cret');
	});

	it('checks, syncs and pulls keys through plugins', async () => {
		const written: string[] = [];
		const vault = new Map([
			['A', 'a'],
			['B', 'b value'],
			['UNLISTED', 'never read'],
		]);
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
		const config = (required: boolean): ShipConfig => {
			const keys = vaultKeys(
				{
					A: {},
					B: {},
					C: { note: 'Turns on C. Set it in the app item.', required: required ? ['app'] : false },
				},
				vault,
			);
			return parseConfig(
				{
					environments: {
						app: { deploy: 'echo ship', keys: keys.app, syncKeysTo: target },
						local: { keys: keys.local },
					},
				},
				'acme/app',
			);
		};
		const run = { ...context(), loadConfig: async () => config(true) };
		expect(await main(['env', 'check', 'app'], run)).toBe(1);
		expect(run.output.join('\n')).toContain(
			'Missing in vault/app, required (add them before deploying):\n  C: Turns on C.',
		);
		expect(await main(['env', 'check', 'local'], run)).toBe(0);
		expect(run.output.join('\n')).toContain(
			'Not set in vault/local, optional (fine to leave out):\n  C: Turns on C.\n',
		);
		expect(run.output.join('\n')).not.toContain('Missing in vault/local');
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Stopped before anything changed: app is missing required keys in vault/app');
		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain(
			'  check every required key of app in vault/app, and list what changes in Host\n',
		);
		expect(run.output.at(-1)).toContain('Deploy app:\n  1. write its keys from vault/app to Host\n  2. echo ship\n');
		expect(commands).toStrictEqual([]);
		expect(written).toStrictEqual([]);

		const optional = { ...context(), loadConfig: async () => config(false) };
		expect(await main(['env', 'check', 'app'], optional)).toBe(0);
		expect(await main(['deploy', 'app', '--yes'], optional)).toBe(0);
		expect(commands).toStrictEqual(['echo ship']);
		expect(written).toStrictEqual(['create A', 'update B b1']);
		written.length = 0;
		expect(await main(['env', 'sync', 'app'], optional)).toBe(1);
		expect(written).toStrictEqual([]);
		expect(await main(['env', 'sync', 'app', '--yes'], optional)).toBe(0);
		expect(written).toStrictEqual(['create A', 'update B b1']);
		expect(optional.output.join('\n')).toContain('In Host but not among the keys (never deleted):\n  OLD');
		expect(optional.output.join('\n')).not.toContain('b value');
		expect(optional.output.join('\n')).not.toContain('UNLISTED');

		expect(await main(['env', 'sync', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('local has nowhere to sync to');
		expect(await main(['env', 'check', 'nowhere'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('Unknown environment "nowhere"');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('.env.local is not ignored by git');
		write('.gitignore', '.env.local\n');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(0);
		expect(readFileSync(path.join(repo.root, '.env.local'), 'utf8')).toContain('B="b value"');
		expect(readFileSync(path.join(repo.root, '.env.local'), 'utf8')).not.toContain('UNLISTED');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('already exists');
		const elsewhere = path.join(path.dirname(repo.root), 'elsewhere');
		writeFileSync(elsewhere, 'untouched');
		rmSync(path.join(repo.root, '.env.local'));
		symlinkSync(elsewhere, path.join(repo.root, '.env.local'));
		expect(await main(['env', 'pull', 'local', '--force'], optional)).toBe(0);
		expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
		expect(statSync(path.join(repo.root, '.env.local')).mode & 0o777).toBe(0o600);
	});

	it('skips beforeDeploy for an emergency fix, and says so in the question', async () => {
		process.env['SHIP_TEST_TOKEN'] = 's3cret';
		const questions: string[] = [];
		const run = {
			...context(),
			ask: async (question: string) => {
				questions.push(question);
				return 'prod';
			},
		};
		expect(await main(['deploy', 'prod', '--skip-before-deploy', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('Before deploy: skipped (--skip-before-deploy):\n  1. echo check\n');
		expect(await main(['deploy', 'prod', '--skip-before-deploy'], run)).toBe(1);
		delete process.env['SHIP_TEST_TOKEN'];
		expect(questions.at(-1)).toContain('to acme.app, then prod WITHOUT beforeDeploy (echo check)?');
		expect(commands).toStrictEqual(['echo deploy', 'echo prod', 'fail verify']);
	});

	it('keeps copy: false keys out of syncKeysTo, gives steps their keys, and stops when writing fails', async () => {
		const written: string[] = [];
		const keys = vaultKeys(
			{ DATABASE_URL: {}, DATABASE_URL_UNPOOLED: { copy: false }, SEED_URL: { required: false } },
			new Map([
				['DATABASE_URL', 'pooled'],
				['DATABASE_URL_UNPOOLED', 'direct'],
			]),
		);
		const target = (failing: boolean): EnvTarget => ({
			create: async (_context, values) => {
				if (failing) {
					throw new Error('Vercel POST answered 403: forbidden');
				}

				written.push(...values.map(({ variable }) => `create ${variable.key}`));
			},
			list: async () => [{ id: 'u1', key: 'DATABASE_URL_UNPOOLED', lockedBecause: null }],
			name: 'Host',
			update: async (_context, values) => {
				written.push(...values.map(({ variable }) => `update ${variable.key}`));
			},
		});
		const config = (
			failing: boolean,
			from: 'DATABASE_URL_UNPOOLED' | 'SEED_URL' = 'DATABASE_URL_UNPOOLED',
		): ShipConfig =>
			parseConfig(
				{
					environments: {
						app: {
							deploy: [{ env: { DATABASE_URL: keys[from] }, run: 'echo migrate' }, 'echo ship'],
							keys: keys.app,
							syncKeysTo: target(failing),
						},
					},
				},
				'acme/app',
			);
		const run = { ...context(), loadConfig: async () => config(false) };
		expect(await main(['env', 'sync', 'app', '--yes'], run)).toBe(0);
		expect(written).toStrictEqual(['create DATABASE_URL']);
		expect(run.output.join('\n')).not.toContain('not among the keys');

		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('  read DATABASE_URL for `echo migrate` from keys.DATABASE_URL_UNPOOLED\n');
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(commands).toStrictEqual(['echo migrate', 'echo ship']);
		expect(environments[0]).toStrictEqual({ DATABASE_URL: 'direct' });
		expect(run.output.join('\n')).not.toContain('direct');
		commands.length = 0;

		const unset = { ...context(), loadConfig: async () => config(false, 'SEED_URL') };
		expect(await main(['deploy', 'app', '--yes'], unset)).toBe(1);
		expect(unset.errors.at(-1)).toBe(
			'Stopped before anything changed: DATABASE_URL for `echo migrate`: SEED_URL is not in vault/app.',
		);
		expect(commands).toStrictEqual([]);

		const failing = { ...context(), loadConfig: async () => config(true) };
		expect(await main(['deploy', 'app', '--yes'], failing)).toBe(1);
		expect(failing.errors.at(-1)).toBe(
			"app wasn't deployed: writing its keys to Host failed: Vercel POST answered 403: forbidden",
		);
		expect(commands).toStrictEqual([]);
		expect(sh('tag', '--list')).toBe('deploy/app/2026-12-13-102030');
	});

	it('refuses a disabled environment, and one that depends on it, with the reason', async () => {
		const run = context();
		expect(await main(['deploy', 'paused', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'paused is disabled (Neon migration until Friday). Remove environments.paused.disabled in ship.config.ts to deploy it again.',
		);
		expect(await main(['deploy', 'after', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('paused is disabled');
		expect(commands).toStrictEqual([]);
	});

	it('prints the plan of a deploy with --dry-run, and runs, reads and records nothing', async () => {
		const run = context();
		delete process.env['SHIP_TEST_TOKEN'];
		expect(await main(['deploy', 'prod', '--dry-run'], run)).toBe(0);
		expect(commands).toStrictEqual([]);
		expect(sh('tag', '--list')).toBe('');
		expect(run.output.at(-1)).toBe(
			[
				'',
				'Dry run: what `deploy` would do. No command ran, no secret was read and nothing was deployed.',
				'',
				'Before anything changes:',
				'  read TOKEN for `echo prod` from env:SHIP_TEST_TOKEN',
				'  ask you to type prod (or pass --confirm prod)',
				'',
				'Before deploy:',
				'  1. echo check',
				'',
				'Deploy acme.app:',
				'  1. echo deploy',
				'  then tag the commit deploy/app/<time>',
				'',
				'Deploy prod:',
				'  1. echo prod',
				'  then tag the commit deploy/prod/<time>',
				'',
				'After deploy of prod (if one fails: vercel rollback):',
				'  1. fail verify',
				'',
				'No release post.',
			].join('\n'),
		);

		write('.gitignore', '/.next-e2e/\n');
		expect(await main(['deploy', 'hosted', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain(
			[
				'It would stop at once:',
				'  !! Commit or stash your changes first.',
				"  !! `vercel deploy` uploads the folder from disk and doesn't read .gitignore. Add these to .vercelignore: /.next-e2e",
				'',
				'Before anything changes:',
				'  check the Vercel CLI sign-in: vercel whoami',
				'  ask you to confirm (or pass --yes)',
			].join('\n'),
		);
		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('  read the Slack token from env:SLACK_BOT_TOKEN\n');
		expect(run.output.at(-1)).toMatch(/Then post the release to #release\.$/u);
		expect(commands).toStrictEqual([]);
	});

	it('checks .vercelignore and the sign-in of the CLIs the commands use before anything else', async () => {
		const run = context();
		write('.gitignore', '/.next-e2e/\n');
		commit('Ignore e2e builds');
		sh('push', '--quiet', 'origin', 'main');
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Add these to .vercelignore: /.next-e2e');
		expect(commands).toStrictEqual([]);

		write('.vercelignore', '/.next-e2e\n');
		commit('Keep e2e builds out of deploys');
		sh('push', '--quiet', 'origin', 'main');
		signedOut.add('vercel whoami');
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			"Stopped before anything changed: the Vercel CLI isn't signed in. Run `vercel login`, then deploy again.",
		);
		expect(commands).toStrictEqual(['vercel whoami']);

		signedOut.clear();
		notInstalled.add('vercel whoami');
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			"Stopped before anything changed: the Vercel CLI isn't installed. Install it (npm install -g vercel), then deploy again.",
		);

		notInstalled.clear();
		commands.length = 0;
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(0);
		expect(commands).toStrictEqual(['vercel whoami', 'echo long', 'vercel deploy --prod']);
	});
});
