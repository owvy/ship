import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { EnvVariable, KeySource, PluginContext } from '../keys/plugin.js';

import { sourceOf } from '../keys/keys.js';
import { requestUrl } from '../test/repo.js';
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
		env: {},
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

/** What `source.editedAt` gives for `place` when programs print what `exec` returns; empty without `editedAt`. */
async function datesFrom(source: KeySource, place: string, exec: PluginContext['exec']): Promise<[string, Date][]> {
	return [...((await source.editedAt?.(pluginContext({ exec }), place)) ?? [])];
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

	it('dates each key by when its item was last edited, from a list that holds no values', async () => {
		const calls: string[][] = [];
		const keys = onePasswordKeys({
			account: 'my',
			items: ['Preview', 'Live'],
			keys: { A: {}, B: {} },
			shared: { item: 'Global', keys: { SHARED: {} } },
			vault: 'Acme',
		});
		const datesOf = async (listing: unknown, item: string): Promise<[string, Date][]> =>
			datesFrom(sourceOf(keys), item, async (_command, commandArguments) => {
				calls.push([...commandArguments]);
				return JSON.stringify(listing);
			});

		const everyItem = [
			'odd',
			null,
			{ id: 'abc', title: 'Live', updated_at: '2026-12-14T10:00:00Z' },
			{ id: 'def', title: 'Global', updated_at: '2026-12-01T08:30:00Z' },
			{ id: 'ghi', title: 'Preview', updated_at: 'not a date' },
		];
		expect(await datesOf(everyItem, 'Live')).toStrictEqual([
			['A', new Date('2026-12-14T10:00:00Z')],
			['B', new Date('2026-12-14T10:00:00Z')],
			['SHARED', new Date('2026-12-01T08:30:00Z')],
		]);
		expect(calls).toStrictEqual([
			['item', 'list', '--vault', 'Acme', '--account', 'my', '--format', 'json'],
			['item', 'list', '--vault', 'Acme', '--account', 'my', '--format', 'json'],
		]);
		// No date, a title listed twice, or no list: the keys are written every time.
		expect(await datesOf(everyItem, 'Preview')).toStrictEqual([['SHARED', new Date('2026-12-01T08:30:00Z')]]);
		const twice = [
			{ id: 'abc', title: 'Live', updated_at: '2026-12-14T10:00:00Z' },
			{ id: 'xyz', title: 'Live', updated_at: '2026-12-15T10:00:00Z' },
			{ id: 'Global', title: 'Shared keys', updated_at: '2026-12-02T00:00:00Z' },
		];
		expect(await datesOf(twice, 'Live')).toStrictEqual([['SHARED', new Date('2026-12-02T00:00:00Z')]]);
		expect(await datesOf({ items: [] }, 'Live')).toStrictEqual([]);
		expect(await datesOf([{ title: 'Live', updated_at: 7 }], 'Live')).toStrictEqual([]);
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

	it("says how to sign in when op fails, with op's last line without its timestamp", async () => {
		const failing = (stderr?: string): PluginContext =>
			pluginContext({
				exec: async () => {
					throw Object.assign(new Error('Command failed'), stderr === undefined ? {} : { stderr });
				},
			});
		await expect(sourceOf(oneKey()).read(failing(), 'Live')).rejects.toThrow(
			'Could not read "Live" from the 1Password vault "Acme". Sign in to the op CLI (or set OP_SERVICE_ACCOUNT_TOKEN; with several accounts, set account or OP_ACCOUNT) and check `op item list --vault "Acme"`.',
		);
		await expect(
			sourceOf(oneKey()).read(
				failing('a warning\n[ERROR]  2026/12/14  20:10:23  account is not signed in  \n'),
				'Live',
			),
		).rejects.toThrow('"Acme" (op: account is not signed in). Sign in');
		await expect(sourceOf(oneKey()).read(failing('  \n'), 'Live')).rejects.toThrow('"Acme". Sign in');
		const long = 'x'.repeat(250);
		await expect(
			sourceOf(oneKey()).read(failing(`first\n   [ERROR] 2026/12/14 20:10:23 ${long}`), 'Live'),
		).rejects.toThrow(`"Acme" (op: ${'x'.repeat(200)}). Sign in`);
		await expect(sourceOf(oneKey()).read(failing('see [ERROR] 2026/12/14 20:10:23 inside'), 'Live')).rejects.toThrow(
			'(op: see [ERROR] 2026/12/14 20:10:23 inside)',
		);
		await expect(sourceOf(oneKey()).read(failing(), 'Live')).rejects.toHaveProperty('cause.message', 'Command failed');
	});

	it('reads only non-empty fields named like variables', async () => {
		const item = {
			fields: [
				null,
				'text',
				{ label: 'API_KEY', value: 'k' },
				{ label: 'EMPTY', value: '' },
				{ label: 'COUNT', value: 3 },
				{ label: 4, value: 'four' },
				{ label: 'password', value: 'p' },
				{ label: 'WITH-DASH', value: 'd' },
				{ label: '_PRIVATE', value: 'u' },
			],
		};
		const keys = onePasswordKeys({
			items,
			keys: { _PRIVATE: {}, API_KEY: {}, COUNT: {}, EMPTY: {}, password: {}, 'WITH-DASH': {} },
			vault: 'Acme',
		});
		const read = async (printed: unknown) => [
			...(await sourceOf(keys).read(pluginContext({ exec: async () => JSON.stringify(printed) }), 'Live')),
		];
		expect(await read(item)).toStrictEqual([
			['_PRIVATE', 'u'],
			['API_KEY', 'k'],
		]);
		expect(await read({})).toStrictEqual([]);
		expect(await read([{ label: 'API_KEY', value: 'k' }])).toStrictEqual([]);
	});

	it("reads from the account it names and gives op's own reason when it fails", async () => {
		const calls: string[][] = [];
		const context = pluginContext({
			exec: async (command, commandArguments) => {
				calls.push([command, ...commandArguments]);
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
			'op',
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
		const missing = sourceOf(oneKey()).read(context, 'Live');
		await expect(missing).rejects.toThrow(
			'The 1Password CLI (op) is not installed. Install it (brew install 1password-cli) and sign in.',
		);
		await expect(missing).rejects.toHaveProperty('cause.code', 'ENOENT');
	});

	it('never puts what op printed in an error', async () => {
		const context = pluginContext({ exec: async () => '{"fields":[{"label":"API_KEY","value":"s3cret"' });
		const failure = await failureOf(
			sourceOf(onePasswordKeys({ items, keys: { API_KEY: {} }, vault: 'Acme' })).read(context, 'Live'),
		);
		expect(failure).toStrictEqual(new Error('op printed something that is not JSON; update the 1Password CLI.'));
		expect(JSON.stringify([String(failure), failure instanceof Error ? String(failure.cause) : ''])).not.toContain(
			's3cret',
		);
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
						{ id: 'e1', key: 'A', target: ['production'], updatedAt: 1_765_800_000_000 },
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
			ignore: ['EDGE_CONFIG'],
			readable: ['NEXT_PUBLIC_*', 'APP_ID'],
			token: 'op://Acme/Vercel/token',
		});
		expect(target.ignore).toStrictEqual([
			'BLOB_READ_WRITE_TOKEN',
			'BLOB_STORE_ID',
			'BLOB_WEBHOOK_PUBLIC_KEY',
			'EDGE_CONFIG',
		]);
		expect(await target.list(context)).toStrictEqual([
			{ id: 'e1', key: 'A', lockedBecause: null, writtenAt: new Date('2025-12-15T12:00:00.000Z') },
			{ id: 'e2', key: 'B', lockedBecause: 'shared by production, preview', writtenAt: null },
			{ id: 'e3', key: 'C', lockedBecause: 'only for Git branch feature', writtenAt: null },
		]);
		await target.create(context, [
			{ value: 'x', variable: variable('NEW', { note: 'Why.' }) },
			{ value: 'pk', variable: variable('NEXT_PUBLIC_KEY') },
			{ value: 'id', variable: variable('APP_ID') },
			{ value: 'l', variable: variable('APP_IDS', { note: 'n'.repeat(501) }) },
		]);
		await target.update(context, [{ id: 'e1', value: 'y', variable: variable('A') }]);
		expect(tokenReads).toBe(1);
		expect(requests.slice(1)).toStrictEqual([
			{
				body: [
					{ comment: 'Why.', key: 'NEW', target: ['production'], type: 'sensitive', value: 'x' },
					{ key: 'NEXT_PUBLIC_KEY', target: ['production'], type: 'encrypted', value: 'pk' },
					{ key: 'APP_ID', target: ['production'], type: 'encrypted', value: 'id' },
					// Only a pattern ending in * matches a prefix; a note is cut to Vercel's 500 characters.
					{ comment: 'n'.repeat(500), key: 'APP_IDS', target: ['production'], type: 'sensitive', value: 'l' },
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
		const ran: string[] = [];
		const bearers: string[] = [];
		const cliEnv = { XDG_DATA_HOME: dataHome };
		const context = (whoami: () => Promise<string>, env: PluginContext['env'] = cliEnv): PluginContext =>
			pluginContext({
				env,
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

		ran.length = 0;
		const withToken = context(
			async () => {
				throw new Error('exit 1');
			},
			{ VERCEL_TOKEN: 'env-token' },
		);
		await target().list(withToken);
		expect(ran).toStrictEqual([]);
		expect(bearers.at(-1)).toBe('Bearer env-token');
		home.mockRestore();
	});

	it('finds the project in VERCEL_PROJECT_ID and VERCEL_ORG_ID, and asks for `vercel link` without them', async () => {
		const urls: string[] = [];
		const context = (env: PluginContext['env']): PluginContext =>
			pluginContext({
				env,
				fetch: async (input) => {
					urls.push(input instanceof Request ? input.url : input.toString());
					return Response.json({ envs: [] });
				},
				rootDirectory: mkdtempSync(path.join(tmpdir(), 'owvy-vercel-')),
			});
		const target = vercel({ environment: 'production', token: 'env:SHIP_VERCEL_TOKEN' });
		await target.list(context({ VERCEL_ORG_ID: 'team_2', VERCEL_PROJECT_ID: 'prj_2' }));
		expect(urls).toStrictEqual(['https://api.vercel.com/v10/projects/prj_2/env?teamId=team_2']);
		await expect(target.list(context({}))).rejects.toThrow(/vercel link/);
	});

	it("names Vercel's error without the body it answered with", async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-'));
		const answers = [
			Response.json({ error: { code: 'forbidden', message: 'Not authorized' }, echoed: 's3cret' }, { status: 403 }),
			new Response('s3cret', { status: 500 }),
			Response.json({ error: { message: 'Busy' } }, { status: 409 }),
			Response.json({ error: 'plain' }, { status: 409 }),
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
		await expect(target.create(context, [value])).rejects.toThrow(
			/^Vercel POST \/v10\/projects\/prj_1\/env answered 409: Busy$/,
		);
		await expect(target.create(context, [value])).rejects.toThrow(
			/^Vercel POST \/v10\/projects\/prj_1\/env answered 409: no error details$/,
		);
	});

	it('finds a project linked with `vercel link --repo`, and sends no teamId for a personal account', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-'));
		mkdirSync(path.join(root, '.vercel'));
		const sent: { readonly headers: Headers; readonly url: string }[] = [];
		const context = pluginContext({
			fetch: async (input, init) => {
				sent.push({ headers: new Headers(init?.headers), url: requestUrl(input) });
				return Response.json({ envs: [] });
			},
			rootDirectory: root,
		});
		const target = vercel({ environment: 'production', token: 'env:SHIP_VERCEL_TOKEN' });
		writeFileSync(
			path.join(root, '.vercel', 'repo.json'),
			JSON.stringify({
				projects: [
					'odd',
					{ directory: 'apps/web', id: 'prj_web' },
					{ directory: '.', id: 'prj_root', orgId: 'team_r' },
				],
			}),
		);
		await target.list(context);
		expect(sent.at(-1)?.url).toBe('https://api.vercel.com/v10/projects/prj_root/env?teamId=team_r');
		expect(sent.at(-1)?.headers.get('content-type')).toBe('application/json');
		expect(target.name).toBe('Vercel');
		expect(target.ignore).toStrictEqual(['BLOB_READ_WRITE_TOKEN', 'BLOB_STORE_ID', 'BLOB_WEBHOOK_PUBLIC_KEY']);

		writeFileSync(path.join(root, '.vercel', 'project.json'), JSON.stringify({ orgId: 'user_1', projectId: 'prj_1' }));
		await target.list(context);
		expect(sent.at(-1)?.url).toBe('https://api.vercel.com/v10/projects/prj_1/env');
	});

	it('reads only usable variables from what Vercel lists', async () => {
		const listing = (envs: unknown): PluginContext => pluginContext({ fetch: async () => Response.json({ envs }) });
		const target = vercel({ environment: 'production', projectId: 'prj_1', token: 'env:T' });
		expect(
			await target.list(
				listing([
					'odd',
					{ id: 'no-key', target: ['production'] },
					{ id: 'e1', key: 'ONE', target: 'production', updatedAt: '1765800000000' },
					{ id: 'e2', key: 'MIXED', target: ['production', 7, 'preview'] },
					{ key: 'NO_ID', target: ['production'] },
				]),
			),
		).toStrictEqual([
			// A date that isn't a number isn't trusted: the key is written every time.
			{ id: 'e1', key: 'ONE', lockedBecause: null, writtenAt: null },
			{ id: 'e2', key: 'MIXED', lockedBecause: 'shared by production, preview', writtenAt: null },
			{ id: null, key: 'NO_ID', lockedBecause: null, writtenAt: null },
		]);
		expect(await target.list(listing('none'))).toStrictEqual([]);
		await expect(target.update(listing([]), [{ id: null, value: 'v', variable: variable('NO_ID') }])).rejects.toThrow(
			'Vercel gave no id for NO_ID.',
		);
	});

	it('tries a list or an update again after a server error, but never a create', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const answers: Response[] = [];
		const methods: string[] = [];
		const context = pluginContext({
			fetch: async (_input, init) => {
				methods.push(init?.method ?? '');
				return answers.shift() ?? Response.json({ envs: [] });
			},
		});
		const target = vercel({ environment: 'production', projectId: 'prj_1', token: 'env:T' });
		answers.push(new Response('down', { status: 502 }));
		const listing = target.list(context);
		await vi.advanceTimersByTimeAsync(1000);
		await expect(listing).resolves.toStrictEqual([]);
		expect(methods).toStrictEqual(['GET', 'GET']);

		answers.push(Response.json({ error: { message: 'Busy' } }, { status: 500 }));
		await expect(
			target.create(context, [{ value: 'v', variable: variable('A', { note: 'n'.repeat(600) }) }]),
		).rejects.toThrow('Vercel POST /v10/projects/prj_1/env answered 500: Busy');
		expect(methods).toStrictEqual(['GET', 'GET', 'POST']);
		vi.useRealTimers();
	});

	it("finds the CLI's sign-in where each system keeps it, skipping a broken one", async () => {
		const home = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-home-'));
		const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home);
		const bearers: string[] = [];
		const context = (env: PluginContext['env']): PluginContext =>
			pluginContext({
				env,
				exec: async () => 'gabriel',
				fetch: async (_input, init) => {
					bearers.push(new Headers(init?.headers).get('authorization') ?? '');
					return Response.json({ envs: [] });
				},
			});
		const save = (folder: string, content: string): void => {
			mkdirSync(folder, { recursive: true });
			writeFileSync(path.join(folder, 'auth.json'), content);
		};
		const list = async (env: PluginContext['env'] = {}) =>
			vercel({ environment: 'production', projectId: 'prj_1' }).list(context(env));

		save(path.join(home, '.vercel'), '{ not json');
		save(path.join(home, '.local', 'share', 'com.vercel.cli'), JSON.stringify({ token: 'linux' }));
		await list();
		expect(bearers.at(-1)).toBe('Bearer linux');
		save(path.join(home, 'Library', 'Application Support', 'com.vercel.cli'), JSON.stringify({ token: 'mac' }));
		await list();
		expect(bearers.at(-1)).toBe('Bearer mac');
		const appData = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-appdata-'));
		save(path.join(appData, 'com.vercel.cli'), JSON.stringify({ token: 'windows' }));
		rmSync(path.join(home, 'Library'), { recursive: true });
		rmSync(path.join(home, '.local'), { recursive: true });
		await list({ APPDATA: appData });
		expect(bearers.at(-1)).toBe('Bearer windows');
		homedir.mockRestore();
	});
});
