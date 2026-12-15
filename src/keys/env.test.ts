import { readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { EnvTarget } from './plugin.js';

import { main } from '../cli/main.js';
import { parseConfig, type ShipConfig } from '../config/config.js';
import { useTestRepo, vaultKeys } from '../test/repo.js';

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
		expect(run.output.at(-1)).toContain('  read DATABASE_URL for `echo migrate` from keys.DATABASE_URL_UNPOOLED\n');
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
});
