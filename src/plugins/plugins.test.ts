import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { EnvVariable, PluginContext } from '../env/plugin.js';

import { sourceOf } from '../env/keys.js';
import { envFileKeys } from './env-files.js';
import { onePasswordKeys } from './one-password.js';
import { vercel } from './vercel.js';

const variable = (key: string, options: Partial<EnvVariable> = {}): EnvVariable => ({
	key,
	note: null,
	required: false,
	...options,
});

function pluginContext(overrides: Partial<PluginContext> = {}): PluginContext {
	return {
		exec: async () => '',
		fetch: async () => Response.json({}),
		readSecret: async () => 'vercel-token',
		rootDirectory: tmpdir(),
		...overrides,
	};
}

/** What `promise` rejects with, or null when it resolves. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
		return null;
	} catch (error) {
		return error;
	}
}

describe('onePasswordKeys', () => {
	const items = ['Preview', 'Live'];
	const oneKey = (): ReturnType<typeof onePasswordKeys> => onePasswordKeys({ items, keys: { A: {} }, vault: 'Acme' });

	it('reads only the listed keys: each from the item the environment picks, shared ones from the shared item', async () => {
		const calls: string[][] = [];
		const fields: Record<string, unknown> = {
			Global: {
				fields: [
					{ label: 'SHARED', value: 's' },
					{ label: 'A', value: 'from-global' },
				],
			},
			Live: {
				fields: [
					{ label: 'A', value: 'a' },
					{ label: 'B', value: '' },
					{ label: 'SHARED', value: 'not-this-one' },
					{ label: 'UNLISTED', value: 'u' },
					{ label: 'notesPlain', value: 'x' },
				],
			},
		};
		const context = pluginContext({
			exec: async (_command, commandArguments) => {
				calls.push([...commandArguments]);
				return JSON.stringify(fields[commandArguments[2] ?? '']);
			},
		});
		const keys = onePasswordKeys({
			items: ['Preview', 'Live'],
			keys: { A: {}, B: { required: ['Live'] } },
			shared: { item: 'Global', keys: { SHARED: {} } },
			vault: 'Acme',
		});
		const source = sourceOf(keys);
		expect(source.places).toStrictEqual(['Preview', 'Live']);
		expect(keys.Live.place).toBe('Live');
		expect(keys.A.key).toBe('A');
		expect(keys.SHARED.key).toBe('SHARED');
		expect([...(await source.read(context, 'Live'))]).toStrictEqual([
			['A', 'a'],
			['SHARED', 's'],
		]);
		expect(calls).toStrictEqual([
			['item', 'get', 'Live', '--vault', 'Acme', '--format', 'json', '--reveal'],
			['item', 'get', 'Global', '--vault', 'Acme', '--format', 'json', '--reveal'],
		]);
		expect(source.describe('Live')).toBe('op://Acme/Live (shared: op://Acme/Global)');
		expect(source.problem()).toBeNull();
		expect(sourceOf(oneKey()).describe('Preview')).toBe('op://Acme/Preview');
	});

	it('reads no shared item without shared keys', async () => {
		const calls: string[] = [];
		const context = pluginContext({
			exec: async (_command, commandArguments) => {
				calls.push(commandArguments[2] ?? '');
				return JSON.stringify({ fields: [{ label: 'A', value: 'a' }] });
			},
		});
		await sourceOf(oneKey()).read(context, 'Preview');
		expect(calls).toStrictEqual(['Preview']);
	});

	it('names a key listed twice, and an item named like a key', () => {
		const twice = onePasswordKeys({
			items: ['Live'],
			keys: { A: {} },
			shared: { item: 'Global', keys: { A: {} } },
			vault: 'Acme',
		});
		expect(sourceOf(twice).problem()).toBe('lists A both in keys and in shared.keys. Keep each key in one of them');
		const clash = onePasswordKeys({ items: ['A'], keys: { A: {} }, vault: 'Acme' });
		expect(sourceOf(clash).problem()).toBe('has a place and a key both named A. Rename one of them');
	});

	it('says how to sign in when op fails', async () => {
		const context = pluginContext({
			exec: async () => {
				throw new Error('not signed in');
			},
		});
		await expect(sourceOf(oneKey()).read(context, 'Live')).rejects.toThrow('Sign in to the op CLI');
	});

	it("reads from the account it names and gives op's own reason when it fails", async () => {
		const calls: string[][] = [];
		const context = pluginContext({
			exec: async (_command, commandArguments) => {
				calls.push([...commandArguments]);
				throw Object.assign(new Error('Command failed'), {
					stderr: '[ERROR] 2026/12/14 20:10:23 multiple accounts found, use --account\n',
				});
			},
		});
		const keys = onePasswordKeys({ account: 'my', items, keys: { A: {} }, vault: 'Acme' });
		await expect(sourceOf(keys).read(context, 'Live')).rejects.toThrow(
			'Could not read "Live" from the 1Password vault "Acme" (op: multiple accounts found, use --account). Sign in to the op CLI (or set OP_SERVICE_ACCOUNT_TOKEN; with several accounts, set account or OP_ACCOUNT) and check `op item list --vault "Acme" --account my`.',
		);
		expect(calls[0]).toStrictEqual([
			'item',
			'get',
			'Live',
			'--vault',
			'Acme',
			'--account',
			'my',
			'--format',
			'json',
			'--reveal',
		]);
	});

	it('says how to install op when it is missing', async () => {
		const context = pluginContext({
			exec: async () => {
				throw Object.assign(new Error('spawn op ENOENT'), { code: 'ENOENT' });
			},
		});
		await expect(sourceOf(oneKey()).read(context, 'Live')).rejects.toThrow(
			'The 1Password CLI (op) is not installed. Install it (brew install 1password-cli) and sign in.',
		);
	});

	it('never puts what op printed in an error', async () => {
		const context = pluginContext({ exec: async () => '{"fields":[{"label":"API_KEY","value":"s3cret"' });
		const failure = await failureOf(
			sourceOf(onePasswordKeys({ items, keys: { API_KEY: {} }, vault: 'Acme' })).read(context, 'Live'),
		);
		expect(failure).toBeInstanceOf(Error);
		expect(JSON.stringify([String(failure), failure instanceof Error ? String(failure.cause) : ''])).not.toContain(
			's3cret',
		);
	});
});

describe('envFileKeys', () => {
	it('reads the files of the set the environment picks, the later one winning, and shared keys from the shared files', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-env-'));
		writeFileSync(path.join(root, '.env'), 'A=1\nB=2\nEMPTY=\nS=shared\n');
		writeFileSync(path.join(root, '.env.production'), 'B=3\nS=own\nOTHER=x\n');
		const context = pluginContext({ rootDirectory: root });
		const keys = envFileKeys({
			files: { demo: ['.env.demo'], production: ['.env', '.env.production'] },
			keys: { A: {}, B: {}, EMPTY: {} },
			shared: { files: ['.env'], keys: { S: {} } },
		});
		const source = sourceOf(keys);
		expect(keys.production.place).toBe('production');
		expect([...(await source.read(context, 'production'))]).toStrictEqual([
			['A', '1'],
			['B', '3'],
			['S', 'shared'],
		]);
		await expect(source.read(context, 'demo')).rejects.toThrow(".env.demo doesn't exist.");
		expect(source.describe('production')).toBe('.env, .env.production (shared: .env)');
		expect(source.describe('nowhere')).toBe('? (shared: .env)');
		expect([...(await source.read(pluginContext({ rootDirectory: root }), 'nowhere'))]).toStrictEqual([
			['S', 'shared'],
		]);
	});
});

describe('vercel', () => {
	it('lists, creates and updates through the API of the linked project', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-'));
		mkdirSync(path.join(root, '.vercel'));
		writeFileSync(path.join(root, '.vercel', 'project.json'), JSON.stringify({ orgId: 'team_1', projectId: 'prj_1' }));
		const requests: { body: unknown; method: string; url: string }[] = [];
		let tokenReads = 0;
		const context = pluginContext({
			readSecret: async () => {
				tokenReads += 1;
				return 'vercel-token';
			},
			fetch: async (input, init) => {
				const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
				requests.push({
					body,
					method: init?.method ?? 'GET',
					url: input instanceof Request ? input.url : input.toString(),
				});
				return Response.json({
					envs: [
						{ id: 'e1', key: 'A', target: ['production'] },
						{ id: 'e2', key: 'B', target: ['production', 'preview'] },
						{ gitBranch: 'feature', id: 'e3', key: 'C', target: ['production'] },
						{ id: 'e4', key: 'D', target: ['preview'] },
					],
				});
			},
			rootDirectory: root,
		});
		const target = vercel({
			environment: 'production',
			ignore: ['BLOB_STORE_ID'],
			readable: ['NEXT_PUBLIC_*', 'APP_ID'],
			token: 'op://Acme/Vercel/token',
		});
		expect(target.ignore).toStrictEqual(['BLOB_STORE_ID']);
		expect(await target.list(context)).toStrictEqual([
			{ id: 'e1', key: 'A', lockedBecause: null },
			{ id: 'e2', key: 'B', lockedBecause: 'shared by production, preview' },
			{ id: 'e3', key: 'C', lockedBecause: 'only for Git branch feature' },
		]);
		await target.create(context, [
			{ value: 'x', variable: variable('NEW', { note: 'Why.' }) },
			{ value: 'pk', variable: variable('NEXT_PUBLIC_KEY') },
			{ value: 'id', variable: variable('APP_ID') },
		]);
		await target.update(context, [{ id: 'e1', value: 'y', variable: variable('A') }]);
		expect(tokenReads).toBe(1);
		expect(requests.slice(1)).toStrictEqual([
			{
				body: [
					{ comment: 'Why.', key: 'NEW', target: ['production'], type: 'sensitive', value: 'x' },
					{ key: 'NEXT_PUBLIC_KEY', target: ['production'], type: 'encrypted', value: 'pk' },
					{ key: 'APP_ID', target: ['production'], type: 'encrypted', value: 'id' },
				],
				method: 'POST',
				url: 'https://api.vercel.com/v10/projects/prj_1/env?teamId=team_1',
			},
			{ body: { value: 'y' }, method: 'PATCH', url: 'https://api.vercel.com/v9/projects/prj_1/env/e1?teamId=team_1' },
		]);
		const preview = vercel({ environment: 'preview', token: 'env:SHIP_VERCEL_TOKEN' });
		expect((await preview.list(context)).map(({ key }) => key)).toStrictEqual(['B', 'D']);
		// Without `readable`, only NEXT_PUBLIC_* keys (in the browser anyway) stay readable.
		await preview.create(context, [
			{ value: 'pk', variable: variable('NEXT_PUBLIC_KEY') },
			{ value: 'id', variable: variable('APP_ID') },
		]);
		expect(requests.at(-1)?.body).toStrictEqual([
			{ key: 'NEXT_PUBLIC_KEY', target: ['preview'], type: 'encrypted', value: 'pk' },
			{ key: 'APP_ID', target: ['preview'], type: 'sensitive', value: 'id' },
		]);
		// Vercel's development environment can't hold sensitive values.
		await vercel({ environment: 'development', token: 'env:SHIP_VERCEL_TOKEN' }).create(context, [
			{ value: 'd', variable: variable('DEV') },
		]);
		expect(requests.at(-1)?.body).toStrictEqual([
			{ key: 'DEV', target: ['development'], type: 'encrypted', value: 'd' },
		]);
	});

	it('uses VERCEL_TOKEN, else the token of `vercel login` after `vercel whoami`', async () => {
		const dataHome = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-cli-'));
		// A real `vercel login` on this machine must not count.
		const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(dataHome, 'home'));
		vi.stubEnv('XDG_DATA_HOME', dataHome);
		vi.stubEnv('APPDATA', '');
		vi.stubEnv('VERCEL_TOKEN', '');
		const ran: string[] = [];
		const bearers: string[] = [];
		const context = (whoami: () => Promise<string>): PluginContext =>
			pluginContext({
				exec: async (command, commandArguments) => {
					ran.push([command, ...commandArguments].join(' '));
					return whoami();
				},
				fetch: async (_input, init) => {
					bearers.push(new Headers(init?.headers).get('authorization') ?? '');
					return Response.json({ envs: [] });
				},
			});
		const signedIn = context(async () => 'gabriel');
		const target = (): ReturnType<typeof vercel> => vercel({ environment: 'production', projectId: 'prj_1' });
		await expect(target().list(signedIn)).rejects.toThrow("Could not find the Vercel CLI's sign-in.");

		mkdirSync(path.join(dataHome, 'home', '.vercel'), { recursive: true });
		writeFileSync(path.join(dataHome, 'home', '.vercel', 'auth.json'), JSON.stringify({ token: 'home-token' }));
		await target().list(signedIn);
		expect(bearers.at(-1)).toBe('Bearer home-token');
		mkdirSync(path.join(dataHome, 'com.vercel.cli'));
		writeFileSync(path.join(dataHome, 'com.vercel.cli', 'auth.json'), JSON.stringify({ token: 'cli-token' }));
		await target().list(signedIn);
		expect(ran).toStrictEqual(['vercel whoami', 'vercel whoami', 'vercel whoami']);
		expect(bearers.at(-1)).toBe('Bearer cli-token');

		const signedOut = context(async () => {
			throw new Error('exit 1');
		});
		await expect(target().list(signedOut)).rejects.toThrow(
			'Sign in to Vercel with `vercel login`, or set VERCEL_TOKEN.',
		);
		const missing = context(async () => {
			throw Object.assign(new Error('spawn vercel ENOENT'), { code: 'ENOENT' });
		});
		await expect(target().list(missing)).rejects.toThrow('The Vercel CLI is not installed.');

		vi.stubEnv('VERCEL_TOKEN', 'env-token');
		ran.length = 0;
		await target().list(signedOut);
		expect(ran).toStrictEqual([]);
		expect(bearers.at(-1)).toBe('Bearer env-token');
		vi.unstubAllEnvs();
		home.mockRestore();
	});

	it("names Vercel's error without the body it answered with", async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-'));
		const answers = [
			Response.json({ error: { code: 'forbidden', message: 'Not authorized' }, echoed: 's3cret' }, { status: 403 }),
			new Response('s3cret', { status: 500 }),
		];
		const context = pluginContext({
			fetch: async () => answers.shift() ?? new Response(null, { status: 500 }),
			rootDirectory: root,
		});
		const target = vercel({ environment: 'production', projectId: 'prj_1', token: 'env:SHIP_VERCEL_TOKEN' });
		const value = { value: 's3cret', variable: variable('A') };
		await expect(target.create(context, [value])).rejects.toThrow(
			'Vercel POST /v10/projects/prj_1/env answered 403: forbidden: Not authorized',
		);
		await expect(target.create(context, [value])).rejects.toThrow(
			/^Vercel POST \/v10\/projects\/prj_1\/env answered 500: no error details$/,
		);
	});
});
