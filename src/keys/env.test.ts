import { readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { EnvTarget } from './plugin.js';

import { main } from '../cli/main.js';
import { parseConfig, type ShipConfig } from '../config/config.js';
import { useTestRepo, vaultKeys } from '../test/repo.js';
import { makeKeys } from './keys.js';

const repo = useTestRepo();

describe('env check, sync and pull', () => {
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
		const run = { ...repo.context(), loadConfig: async () => config(true) };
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
		expect(repo.commands).toStrictEqual([]);
		expect(written).toStrictEqual([]);

		const optional = { ...repo.context(), loadConfig: async () => config(false) };
		expect(await main(['env', 'check', 'app'], optional)).toBe(0);
		expect(await main(['deploy', 'app', '--yes'], optional)).toBe(0);
		expect(repo.commands).toStrictEqual(['echo ship']);
		expect(written).toStrictEqual(['create A', 'update B b1']);
		written.length = 0;
		expect(await main(['env', 'sync', 'app'], optional)).toBe(1);
		expect(written).toStrictEqual([]);
		optional.waits.length = 0;
		expect(await main(['env', 'sync', 'app', '--yes'], optional)).toBe(0);
		expect(written).toStrictEqual(['create A', 'update B b1']);
		expect(optional.waits).toStrictEqual([
			'Reading vault/app',
			'Reading what Host holds',
			'Creating 1 in Host',
			'Writing 1 to Host',
		]);
		expect(optional.output.join('\n')).toContain('In Host but not among the keys (never deleted):\n  OLD');
		expect(optional.output.join('\n')).not.toContain('b value');
		expect(optional.output.join('\n')).not.toContain('UNLISTED');

		expect(await main(['env', 'sync', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('local has nowhere to sync to');
		expect(await main(['env', 'check', 'nowhere'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('Unknown environment "nowhere"');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('.env.local is not ignored by git');
		repo.write('.gitignore', '.env.local\n');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(0);
		expect(readFileSync(path.join(repo.root(), '.env.local'), 'utf8')).toContain("B='b value'");
		expect(readFileSync(path.join(repo.root(), '.env.local'), 'utf8')).not.toContain('UNLISTED');
		expect(await main(['env', 'pull', 'local'], optional)).toBe(1);
		expect(optional.errors.at(-1)).toContain('already exists');
		const elsewhere = path.join(path.dirname(repo.root()), 'elsewhere');
		writeFileSync(elsewhere, 'untouched');
		rmSync(path.join(repo.root(), '.env.local'));
		symlinkSync(elsewhere, path.join(repo.root(), '.env.local'));
		expect(await main(['env', 'pull', 'local', '--force'], optional)).toBe(0);
		expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
		expect(statSync(path.join(repo.root(), '.env.local')).mode & 0o777).toBe(0o600);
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
		const run = { ...repo.context(), loadConfig: async () => config(false) };
		expect(await main(['env', 'sync', 'app', '--yes'], run)).toBe(0);
		expect(written).toStrictEqual(['create DATABASE_URL']);
		expect(run.output.join('\n')).not.toContain('not among the keys');

		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain(
			'  read DATABASE_URL for `echo migrate` from keys.DATABASE_URL_UNPOOLED of app\n',
		);
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(repo.commands).toStrictEqual(['echo migrate', 'echo ship']);
		expect(repo.environments[0]).toStrictEqual({ DATABASE_URL: 'direct' });
		expect(run.output.join('\n')).not.toContain('direct');
		repo.commands.length = 0;

		const unset = { ...repo.context(), loadConfig: async () => config(false, 'SEED_URL') };
		expect(await main(['deploy', 'app', '--yes'], unset)).toBe(1);
		expect(unset.errors.at(-1)).toBe(
			'Stopped before anything changed: DATABASE_URL for `echo migrate`: SEED_URL is not in vault/app.',
		);
		expect(repo.commands).toStrictEqual([]);

		const failing = { ...repo.context(), loadConfig: async () => config(true) };
		expect(await main(['deploy', 'app', '--yes'], failing)).toBe(1);
		expect(failing.errors.at(-1)).toBe(
			"app wasn't deployed: writing its keys to Host failed: Vercel POST answered 403: forbidden",
		);
		expect(repo.commands).toStrictEqual([]);
		expect(repo.sh('tag', '--list')).toBe('deploy/app/2026-12-13-102030');
	});

	it("gives each environment's beforeDeploy its own keys, before anything changes", async () => {
		const keys = makeKeys({
			describe: (place) => `vault/${place}`,
			keys: { DATABASE_URL_UNPOOLED: { copy: false } },
			name: 'Vault',
			places: ['Preview', 'Live'],
			problem: () => null,
			read: async (_context, place) => new Map([['DATABASE_URL_UNPOOLED', `owner of ${place}`]]),
		});
		const check = { env: { DATABASE_URL: keys.DATABASE_URL_UNPOOLED }, run: 'echo check' };
		const config = parseConfig(
			{
				environments: {
					app: { beforeDeploy: [check, 'echo tests'], dependsOn: ['demo'], deploy: 'echo app', keys: keys.Live },
					demo: { beforeDeploy: [check, 'echo tests'], deploy: 'echo demo', keys: keys.Preview },
				},
			},
			'acme/app',
		);
		const run = { ...repo.context(), loadConfig: async () => config };
		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain(
			'Before deploy:\n  1. echo check (for demo)\n  2. echo tests\n  3. echo check (for app)\n\n',
		);
		expect(run.output.at(-1)).toContain(
			'  read DATABASE_URL for `echo check` from keys.DATABASE_URL_UNPOOLED of demo\n  read DATABASE_URL for `echo check` from keys.DATABASE_URL_UNPOOLED of app\n',
		);

		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(repo.commands).toStrictEqual(['echo check', 'echo tests', 'echo check', 'echo demo', 'echo app']);
		expect(repo.environments.slice(0, 3)).toStrictEqual([
			{ DATABASE_URL: 'owner of Preview' },
			{},
			{ DATABASE_URL: 'owner of Live' },
		]);
		expect(run.output.join('\n')).not.toContain('owner of');
		expect(run.output.filter((line) => line.startsWith('\n==> Before deploy'))).toStrictEqual([
			'\n==> Before deploy 1/3: echo check (for demo)',
			'\n==> Before deploy 2/3: echo tests',
			'\n==> Before deploy 3/3: echo check (for app)',
		]);
	});

	it('masks what it reads, shows one short line per note, and says how to call it', async () => {
		const masked: string[] = [];
		const questions: string[] = [];
		const calls: string[] = [];
		const long = 'x'.repeat(120);
		const keys = vaultKeys(
			{
				A: {},
				B: { note: 'Use v1.2 or later. Not 1.1.' },
				C: { note: 'First line\r\nsecond line.' },
				D: { note: long, required: false },
				E: { note: 'y'.repeat(100), required: false },
				F: { note: 'Turns on F' },
			},
			new Map([
				['A', 'a'],
				['B', ''],
				['F', 'f'],
			]),
		);
		const target = (locked: boolean): EnvTarget => ({
			create: async (_context, values) => {
				calls.push(`create ${values.map(({ variable }) => variable.key).join(' ')}`);
			},
			list: async () => [{ id: 'f1', key: 'F', lockedBecause: locked ? 'shared' : null }],
			name: 'Host',
			update: async (_context, values) => {
				calls.push(`update ${values.map(({ variable }) => variable.key).join(' ')}`);
			},
		});
		const config = (locked: boolean): ShipConfig =>
			parseConfig(
				{ environments: { app: { deploy: 'echo ship', keys: keys.app, syncKeysTo: target(locked) }, bare: {} } },
				'acme/app',
			);
		const run = {
			...repo.context(),
			confirm: async (question: string) => {
				questions.push(question);
				return true;
			},
			loadConfig: async () => config(false),
			mask: (value: string) => {
				masked.push(value);
			},
		};

		expect(await main(['env', 'check', 'app'], run)).toBe(1);
		expect(masked).toStrictEqual(['a', 'f']);
		expect(run.output.join('\n')).toContain(
			'Missing in vault/app, required (add them before deploying):\n  B: Use v1.2 or later.\n  C: First line',
		);
		expect(run.output.join('\n')).toContain(
			`Not set in vault/app, optional (fine to leave out):\n  D: ${'x'.repeat(99)}…\n  E: ${'y'.repeat(100)}`,
		);

		expect(await main(['env', 'sync', 'app'], run)).toBe(0);
		expect(questions).toStrictEqual(['\nWrite 2 keys to Host (app)?']);
		// Only what there is to write: no empty create or update.
		expect(calls).toStrictEqual(['create A', 'update F']);

		calls.length = 0;
		const locked = { ...run, loadConfig: async () => config(true) };
		const onlyA = vaultKeys({ A: {} }, new Map());
		const empty = {
			...run,
			loadConfig: async () =>
				parseConfig({ environments: { app: { keys: onlyA.app, syncKeysTo: target(true) } } }, 'acme/app'),
		};
		expect(await main(['env', 'sync', 'app'], empty)).toBe(0);
		expect(empty.output.at(-1)).toBe('\nNothing to change.');
		expect(await main(['env', 'sync', 'app', '--yes'], locked)).toBe(0);
		expect(calls).toStrictEqual(['create A']);
		expect(questions).toHaveLength(1);

		expect(await main(['env'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Usage: owvy-ship env check|sync|pull <env>');
		expect(await main(['env', 'check'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Usage: owvy-ship env check <env>');
		expect(await main(['env', 'check', 'bare'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'bare has no keys. Set environments.bare.keys in ship.config.ts, such as keys.Live from onePasswordKeys({ ... }).',
		);
	});

	it('pulls to the file it is given', async () => {
		const keys = vaultKeys({ A: {} }, new Map([['A', 'a']]));
		const run = {
			...repo.context(),
			loadConfig: async () => parseConfig({ environments: { local: { keys: keys.local } } }, 'acme/app'),
		};
		repo.write('.gitignore', '.env.dev\n');
		expect(await main(['env', 'pull', 'local', '--file', '.env.dev'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('\nWrote 1 keys to .env.dev.');
		expect(readFileSync(path.join(repo.root(), '.env.dev'), 'utf8')).toContain('A=a');
	});

	it('writes nothing when a deploy finds nothing to change', async () => {
		const keys = vaultKeys({ A: {} }, new Map([['A', 'a']]));
		const calls: string[] = [];
		const target: EnvTarget = {
			create: async () => {
				calls.push('create');
			},
			list: async () => [{ id: 'a1', key: 'A', lockedBecause: 'shared' }],
			name: 'Host',
			update: async () => {
				calls.push('update');
			},
		};
		const run = {
			...repo.context(),
			loadConfig: async () =>
				parseConfig({ environments: { app: { deploy: 'echo ship', keys: keys.app, syncKeysTo: target } } }, 'acme/app'),
		};
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(run.output).toContain('Nothing to change.');
		expect(calls).toStrictEqual([]);
	});

	it('writes on deploy only the keys changed since the target got them; env sync writes them all', async () => {
		const at = (day: number): Date => new Date(Date.UTC(2026, 11, day));
		const edited = (fails: boolean): ReadonlyMap<string, Date> => {
			if (fails) {
				throw new Error('The vault is locked.');
			}

			return new Map([
				['A', at(10)],
				['B', at(10)],
				['C', at(10)],
			]);
		};
		const keys = (fails: boolean) =>
			makeKeys({
				describe: (place) => `vault/${place}`,
				editedAt: async () => edited(fails),
				keys: { A: {}, B: {}, C: {} },
				name: 'Vault',
				places: ['app'],
				problem: () => null,
				read: async () =>
					new Map([
						['A', 'a'],
						['B', 'b'],
						['C', 'c'],
					]),
			});
		const calls: string[] = [];
		// When the target last got B; a later entry replaces it.
		const bWritten = [at(11)];
		const target: EnvTarget = {
			create: async () => {
				calls.push('create');
			},
			list: async () => [
				{ id: 'a1', key: 'A', lockedBecause: null, writtenAt: at(9) },
				{ id: 'b1', key: 'B', lockedBecause: null, writtenAt: bWritten.at(-1) ?? null },
				{ id: 'c1', key: 'C', lockedBecause: null, writtenAt: at(12) },
			],
			name: 'Host',
			update: async (_context, values) => {
				calls.push(`update ${values.map(({ variable }) => variable.key).join(' ')}`);
			},
		};
		const run = (fails = false) => ({
			...repo.context(),
			loadConfig: async () =>
				parseConfig(
					{ environments: { app: { deploy: 'echo ship', keys: keys(fails).app, syncKeysTo: target } } },
					'acme/app',
				),
		});
		const plan = run();
		expect(await main(['deploy', 'app', '--dry-run'], plan)).toBe(0);
		expect(plan.output.at(-1)).toContain(
			'  1. write its keys from vault/app to Host (only those changed since Host got them)\n',
		);

		const deploy = run();
		expect(await main(['deploy', 'app', '--yes'], deploy)).toBe(0);
		expect(deploy.output).toContain('\nWrite again in Host (changed in Vault since Host got them):\n  A');
		expect(deploy.output).toContain(
			"\n2 keys unchanged in Vault since Host got them. `owvy-ship env sync app` writes every key again (or every deploy, with syncKeysOnDeploy: 'all').",
		);
		expect(deploy.output.join('\n')).not.toContain("can't be read back");
		expect(calls).toStrictEqual(['update A']);
		expect(deploy.waits).toStrictEqual([
			'Reading vault/app',
			'Reading when vault/app changed',
			'Reading what Host holds',
			'Writing 1 to Host',
		]);

		calls.length = 0;
		const sync = run();
		expect(await main(['env', 'sync', 'app', '--yes'], sync)).toBe(0);
		expect(sync.output).toContain("\nWrite again in Host (its values can't be read back to compare):\n  A\n  B\n  C");
		expect(calls).toStrictEqual(['update A B C']);

		calls.length = 0;
		bWritten.push(at(8));
		const again = run();
		expect(await main(['deploy', 'app', '--yes'], again)).toBe(0);
		expect(again.output).toContain('\nWrite again in Host (changed in Vault since Host got them):\n  A\n  B');
		expect(again.output).toContain(
			"\n1 key unchanged in Vault since Host got them. `owvy-ship env sync app` writes every key again (or every deploy, with syncKeysOnDeploy: 'all').",
		);
		expect(calls).toStrictEqual(['update A B']);

		const locked = run(true);
		expect(await main(['deploy', 'app', '--yes'], locked)).toBe(1);
		expect(locked.errors.at(-1)).toBe('Stopped before anything changed: The vault is locked.');
	});

	it('lets each environment choose which keys a deploy writes: changed ones, all or none', async () => {
		const at = (day: number): Date => new Date(Date.UTC(2026, 11, day));
		const keys = makeKeys({
			describe: (place) => `vault/${place}`,
			editedAt: async () =>
				new Map([
					['A', at(10)],
					['B', at(10)],
				]),
			keys: { A: {}, B: {} },
			name: 'Vault',
			places: ['app'],
			problem: () => null,
			read: async () =>
				new Map([
					['A', 'a'],
					['B', 'b'],
				]),
		});
		const calls: string[] = [];
		const target: EnvTarget = {
			create: async () => {
				calls.push('create');
			},
			// A changed in the vault after the host got it; B was edited in the host later.
			list: async () => [
				{ id: 'a1', key: 'A', lockedBecause: null, writtenAt: at(9) },
				{ id: 'b1', key: 'B', lockedBecause: null, writtenAt: at(11) },
			],
			name: 'Host',
			update: async (_context, values) => {
				calls.push(`update ${values.map(({ variable }) => variable.key).join(' ')}`);
			},
		};
		const run = (syncKeysOnDeploy?: string) => ({
			...repo.context(),
			loadConfig: async () =>
				parseConfig(
					{
						environments: {
							app: {
								deploy: 'echo ship',
								keys: keys.app,
								syncKeysTo: target,
								...(syncKeysOnDeploy !== undefined && { syncKeysOnDeploy }),
							},
						},
					},
					'acme/app',
				),
		});
		const deployed = async (syncKeysOnDeploy?: string) => {
			calls.length = 0;
			const plan = run(syncKeysOnDeploy);
			expect(await main(['deploy', 'app', '--dry-run'], plan)).toBe(0);
			const deploy = run(syncKeysOnDeploy);
			expect(await main(['deploy', 'app', '--yes'], deploy)).toBe(0);
			return { calls: [...calls], output: deploy.output.join(''), plan: plan.output.join(''), waits: deploy.waits };
		};

		const changed = await deployed();
		expect(changed.calls).toStrictEqual(['update A']);
		expect(changed.plan).toContain('1. write its keys from vault/app to Host (only those changed since Host got them)');
		expect(changed.output).toContain("(or every deploy, with syncKeysOnDeploy: 'all')");

		const all = await deployed('all');
		expect(all.calls).toStrictEqual(['update A B']);
		expect(all.waits).toStrictEqual(['Reading vault/app', 'Reading what Host holds', 'Writing 2 to Host']);
		expect(all.plan).toContain('1. write its keys from vault/app to Host\n');
		expect(all.plan).toContain('check every required key of app in vault/app, and list what changes in Host');

		const never = await deployed('never');
		expect(never.calls).toStrictEqual([]);
		expect(never.plan).not.toContain('write its keys');
		expect(never.plan).toContain('check every required key of app in vault/app\n');
		expect(never.output).toContain(
			"app: every required key is in vault/app. Its keys aren't written to Host on deploy: `owvy-ship env sync app` does that.",
		);
		expect(never.waits).toStrictEqual(['Reading vault/app']);

		expect(() =>
			parseConfig({ environments: { app: { keys: keys.app, syncKeysOnDeploy: 'some' } } }, 'acme/app'),
		).toThrow(/syncKeysOnDeploy.*must be 'changed', 'all' or 'never'/);
	});

	it('says in words what it checks, plans and writes', async () => {
		const keys = vaultKeys(
			{ A: {}, B: {}, C: {} },
			new Map([
				['A', 'a'],
				['B', 'b'],
				['C', 'c'],
			]),
		);
		const calls: string[] = [];
		const target = (down: boolean): EnvTarget => ({
			create: async (_context, values) => {
				calls.push(`create ${values.map(({ variable }) => variable.key).join(' ')}`);
			},
			list: async () => {
				if (down) {
					throw new Error('Host is down.');
				}

				return [
					{ id: 'a1', key: 'A', lockedBecause: null },
					{ id: 'b1', key: 'B', lockedBecause: 'it is shared with other projects' },
				];
			},
			name: 'Host',
			update: async (_context, values) => {
				calls.push(`update ${values.map(({ variable }) => variable.key).join(' ')}`);
			},
		});
		const config = (down: boolean): ShipConfig =>
			parseConfig(
				{
					environments: {
						app: { deploy: 'echo app', keys: keys.app, syncKeysTo: target(down) },
						plain: { deploy: 'echo plain', keys: keys.app },
					},
				},
				'acme/app',
			);
		const run = { ...repo.context(), loadConfig: async () => config(false) };
		expect(await main(['env', 'check', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('\napp: every required key is in vault/app (3 found).');

		run.output.length = 0;
		expect(await main(['env', 'sync', 'app', '--yes'], run)).toBe(0);
		expect(run.output.slice(-6)).toStrictEqual([
			'\nLeft alone (fix them in Host, then run again):\n  B: it is shared with other projects',
			'\nCreate in Host:\n  C',
			"\nWrite again in Host (its values can't be read back to compare):\n  A",
			'Created 1.',
			'Wrote 1 again.',
			'Redeploy for the new values to take effect.',
		]);
		expect(calls).toStrictEqual(['create C', 'update A']);

		run.output.length = 0;
		expect(await main(['deploy', 'plain', '--yes'], run)).toBe(0);
		expect(run.output).toContain('\n==> Every required key of plain in vault/app?');
		expect(run.output).toContain('plain: every required key is in vault/app.');

		const down = { ...repo.context(), loadConfig: async () => config(true) };
		expect(await main(['deploy', 'app', '--yes'], down)).toBe(1);
		expect(down.errors.at(-1)).toBe('Stopped before anything changed: Host is down.');
		expect(repo.commands).toStrictEqual(['echo plain']);
	});
});
