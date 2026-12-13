import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { EnvVariable, PluginContext } from '../env/plugin.js';

import { envFiles } from './env-files.js';
import { onePassword } from './one-password.js';
import { vercel } from './vercel.js';

const variable = (key: string, options: Partial<EnvVariable> = {}): EnvVariable => ({
	key,
	note: null,
	required: false,
	secret: true,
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

describe('onePassword', () => {
	it("reads the environment's item over the shared one, keeping only variable-like fields", async () => {
		const calls: string[][] = [];
		const items: Record<string, unknown> = {
			Global: {
				fields: [
					{ label: 'SHARED', value: 's' },
					{ label: 'A', value: 'old' },
				],
			},
			Live: {
				fields: [
					{ label: 'A', value: 'a' },
					{ label: 'B', value: '' },
					{ label: 'notesPlain', value: 'x' },
					{ label: 'password', value: 'y' },
				],
			},
		};
		const context = pluginContext({
			exec: async (_command, commandArguments) => {
				calls.push([...commandArguments]);
				return JSON.stringify(items[commandArguments[2] ?? '']);
			},
		});
		const source = onePassword({ item: 'Live', sharedItem: 'Global', vault: 'Acme' });
		expect([...(await source.read(context))]).toStrictEqual([
			['SHARED', 's'],
			['A', 'a'],
		]);
		expect(calls).toStrictEqual([
			['item', 'get', 'Global', '--vault', 'Acme', '--format', 'json', '--reveal'],
			['item', 'get', 'Live', '--vault', 'Acme', '--format', 'json', '--reveal'],
		]);
		expect(source.describe()).toBe('op://Acme/Live or op://Acme/Global');
		expect(onePassword({ item: 'Preview', vault: 'Acme' }).describe()).toBe('op://Acme/Preview');
	});

	it('says how to sign in when op fails', async () => {
		const context = pluginContext({
			exec: async () => {
				throw new Error('not signed in');
			},
		});
		await expect(onePassword({ item: 'Live', vault: 'Acme' }).read(context)).rejects.toThrow('Sign in to the op CLI');
	});

	it('says how to install op when it is missing', async () => {
		const context = pluginContext({
			exec: async () => {
				throw Object.assign(new Error('spawn op ENOENT'), { code: 'ENOENT' });
			},
		});
		await expect(onePassword({ item: 'Live', vault: 'Acme' }).read(context)).rejects.toThrow(
			'The 1Password CLI (op) is not installed. Install it (brew install 1password-cli) and sign in.',
		);
	});

	it('never puts what op printed in an error', async () => {
		const context = pluginContext({ exec: async () => '{"fields":[{"label":"API_KEY","value":"s3cret"' });
		const failure = await failureOf(onePassword({ item: 'Live', vault: 'Acme' }).read(context));
		expect(failure).toBeInstanceOf(Error);
		expect(JSON.stringify([String(failure), failure instanceof Error ? String(failure.cause) : ''])).not.toContain(
			's3cret',
		);
	});
});

describe('envFiles', () => {
	it('reads the files in order, the later one winning', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-env-'));
		writeFileSync(path.join(root, '.env'), 'A=1\nB=2\nEMPTY=\n');
		writeFileSync(path.join(root, '.env.production'), 'B=3\n');
		const context = pluginContext({ rootDirectory: root });
		expect([...(await envFiles('.env', '.env.production').read(context))]).toStrictEqual([
			['A', '1'],
			['B', '3'],
		]);
		await expect(envFiles('.env.demo').read(context)).rejects.toThrow(".env.demo doesn't exist.");
		expect(envFiles('.env', '.env.production').describe()).toBe('.env, .env.production');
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
		const target = vercel({ environment: 'production', ignore: ['BLOB_STORE_ID'] });
		expect(target.ignore).toStrictEqual(['BLOB_STORE_ID']);
		expect(await target.list(context)).toStrictEqual([
			{ id: 'e1', key: 'A', lockedBecause: null },
			{ id: 'e2', key: 'B', lockedBecause: 'shared by production, preview' },
			{ id: 'e3', key: 'C', lockedBecause: 'only for Git branch feature' },
		]);
		await target.create(context, [
			{ value: 'x', variable: variable('NEW', { note: 'Why.' }) },
			{ value: 'pk', variable: variable('PUBLIC', { secret: false }) },
		]);
		await target.update(context, [{ id: 'e1', value: 'y', variable: variable('A') }]);
		expect(tokenReads).toBe(1);
		expect(requests.slice(1)).toStrictEqual([
			{
				body: [
					{ comment: 'Why.', key: 'NEW', target: ['production'], type: 'sensitive', value: 'x' },
					{ key: 'PUBLIC', target: ['production'], type: 'encrypted', value: 'pk' },
				],
				method: 'POST',
				url: 'https://api.vercel.com/v10/projects/prj_1/env?teamId=team_1',
			},
			{ body: { value: 'y' }, method: 'PATCH', url: 'https://api.vercel.com/v9/projects/prj_1/env/e1?teamId=team_1' },
		]);
		expect((await vercel({ environment: 'preview' }).list(context)).map(({ key }) => key)).toStrictEqual(['B', 'D']);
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
		const target = vercel({ environment: 'production', projectId: 'prj_1' });
		const value = { value: 's3cret', variable: variable('A') };
		await expect(target.create(context, [value])).rejects.toThrow(
			'Vercel POST /v10/projects/prj_1/env answered 403: forbidden: Not authorized',
		);
		await expect(target.create(context, [value])).rejects.toThrow(
			/^Vercel POST \/v10\/projects\/prj_1\/env answered 500: no error details$/,
		);
	});
});
