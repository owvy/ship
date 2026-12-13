import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { EnvVariable, PluginContext } from '../env/plugin.js';

import { onePassword } from './one-password.js';
import { vercel } from './vercel.js';

const variable = (key: string, options: Partial<EnvVariable> = {}): EnvVariable => ({
	key,
	note: null,
	required: false,
	secret: true,
	shared: false,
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

describe('onePassword', () => {
	it('reads each item once and picks fields by label', async () => {
		const calls: string[][] = [];
		const items: Record<string, unknown> = {
			Global: { fields: [{ label: 'SHARED', value: 's' }] },
			Live: { fields: [{ label: 'A', value: 'a' }, { label: 'B', value: '' }, { label: 'notesPlain' }] },
		};
		const context = pluginContext({
			exec: async (_command, commandArguments) => {
				calls.push([...commandArguments]);
				return JSON.stringify(items[commandArguments[2] ?? '']);
			},
		});
		const source = onePassword({ items: { app: 'Live' }, sharedItem: 'Global', vault: 'Acme' });
		const values = await source.read(context, 'app', [
			variable('A'),
			variable('B'),
			variable('C'),
			variable('SHARED', { shared: true }),
		]);
		expect([...values]).toStrictEqual([
			['A', 'a'],
			['SHARED', 's'],
		]);
		expect(calls).toStrictEqual([
			['item', 'get', 'Live', '--vault', 'Acme', '--format', 'json', '--reveal'],
			['item', 'get', 'Global', '--vault', 'Acme', '--format', 'json', '--reveal'],
		]);
		expect(source.describe('app', variable('A'))).toBe('op://Acme/Live/A');
		await expect(source.read(context, 'demo', [variable('A')])).rejects.toThrow('no item for "demo"');
	});

	it('says how to sign in when op fails', async () => {
		const context = pluginContext({
			exec: async () => {
				throw new Error('not signed in');
			},
		});
		await expect(
			onePassword({ items: { app: 'Live' }, vault: 'Acme' }).read(context, 'app', [variable('A')]),
		).rejects.toThrow('Sign in to the op CLI');
	});
});

describe('vercel', () => {
	it('lists, creates and updates through the API of the linked project', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-vercel-'));
		mkdirSync(path.join(root, '.vercel'));
		writeFileSync(path.join(root, '.vercel', 'project.json'), JSON.stringify({ orgId: 'team_1', projectId: 'prj_1' }));
		const requests: { body: unknown; method: string; url: string }[] = [];
		const context = pluginContext({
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
		const target = vercel({ environments: { app: 'production' } });
		expect(await target.list(context, 'app')).toStrictEqual([
			{ id: 'e1', key: 'A', lockedBecause: null },
			{ id: 'e2', key: 'B', lockedBecause: 'shared by production, preview' },
			{ id: 'e3', key: 'C', lockedBecause: 'only for Git branch feature' },
		]);
		await target.create(context, 'app', [
			{ value: 'x', variable: variable('NEW', { note: 'Why.' }) },
			{ value: 'pk', variable: variable('PUBLIC', { secret: false }) },
		]);
		await target.update(context, 'app', [{ id: 'e1', value: 'y', variable: variable('A') }]);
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
		await expect(target.list(context, 'demo')).rejects.toThrow('no Vercel environment for "demo"');
	});
});
