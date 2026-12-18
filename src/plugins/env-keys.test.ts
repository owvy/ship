import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';

import type { PluginContext } from '../keys/plugin.js';

import { main } from '../cli/main.js';
import { parseConfig } from '../config/config.js';
import { sourceOf } from '../keys/keys.js';
import { useTestRepo } from '../test/repo.js';
import { envKeys } from './env-keys.js';

const repo = useTestRepo();

const withEnv = (env: Record<string, string>): PluginContext => ({
	env,
	exec: async () => {
		throw new Error('envKeys runs no program');
	},
	fetch: async () => {
		throw new Error('envKeys reaches no network');
	},
	readSecret: async () => {
		throw new Error('envKeys reads no secret');
	},
	rootDirectory: tmpdir(),
});

describe('envKeys', () => {
	it("reads each environment's keys from its place's variables, and shared keys by their own name", async () => {
		const keys = envKeys({
			keys: { DATABASE_URL: {}, STRIPE_KEY: { required: ['Live'] } },
			places: ['Preview', 'Live', 'next-stage'],
			shared: { SLACK_BOT_TOKEN: {} },
		});
		const source = sourceOf(keys);
		const context = withEnv({
			DATABASE_URL: 'not this one',
			LIVE_DATABASE_URL: 'live-db',
			LIVE_SLACK_BOT_TOKEN: 'not this one',
			NEXT_STAGE_DATABASE_URL: 'next-db',
			PREVIEW_DATABASE_URL: 'preview-db',
			PREVIEW_STRIPE_KEY: '',
			SLACK_BOT_TOKEN: 'slack',
		});
		expect([...(await source.read(context, 'Live'))]).toStrictEqual([
			['DATABASE_URL', 'live-db'],
			['SLACK_BOT_TOKEN', 'slack'],
		]);
		// An empty variable, as GitHub passes a secret it lacks, counts as missing.
		expect([...(await source.read(context, 'Preview'))]).toStrictEqual([
			['DATABASE_URL', 'preview-db'],
			['SLACK_BOT_TOKEN', 'slack'],
		]);
		expect((await source.read(context, 'next-stage')).get('DATABASE_URL')).toBe('next-db');
		expect(keys.Live.place).toBe('Live');
		expect(keys.SLACK_BOT_TOKEN.key).toBe('SLACK_BOT_TOKEN');
		expect(source.describe('Live')).toBe('env LIVE_* (shared: env *)');
		expect(source.name).toBe('Environment variables');
		expect(source.editedAt).toBeUndefined();
		expect(source.problem()).toBeNull();
	});

	it('takes the variable names an app chooses, and works without shared keys', async () => {
		const own = sourceOf(
			envKeys({ keys: { TOKEN: {} }, places: ['live'], variable: (key, place) => `${key}__${place}` }),
		);
		expect([...(await own.read(withEnv({ LIVE_TOKEN: 'no', TOKEN__live: 'yes' }), 'live'))]).toStrictEqual([
			['TOKEN', 'yes'],
		]);
		expect(own.describe('live')).toBe('env *__live');
		expect(own.shared).toBeNull();
	});

	it('refuses two places that would read the same variables', () => {
		expect(() => envKeys({ keys: { A: {} }, places: ['Live', 'next-stage', 'next_stage'] })).toThrow(
			'envKeys: two places read NEXT_STAGE_*. Rename one, or name the variables with variable.',
		);
		expect(() =>
			envKeys({ keys: { A: {} }, places: ['Live', 'live'], variable: (key, place) => `${place}_${key}` }),
		).not.toThrow();
	});

	it('says when a key is both an own and a shared key', () => {
		const twice = envKeys({ keys: { A: {} }, places: ['Live'], shared: { A: {} } });
		expect(sourceOf(twice).problem()).toBe('lists A both in keys and in shared.keys. Keep each key in one of them');
	});

	it('deploys from CI with only the keys its steps read', async () => {
		const ci = envKeys({ keys: { DATABASE_URL_UNPOOLED: {} }, places: ['Live'] });
		const run = (env: Record<string, string>) => ({
			...repo.context({ env }),
			loadConfig: async () =>
				parseConfig(
					{
						environments: {
							app: {
								deploy: [
									{ env: { DATABASE_URL: ci.DATABASE_URL_UNPOOLED }, run: 'npx migrate' },
									'vercel deploy --prod',
								],
								keys: ci.Live,
							},
						},
					},
					'acme/app',
				),
		});

		const missing = run({});
		expect(await main(['deploy', 'app', '--yes'], missing)).toBe(1);
		expect(missing.output.join('')).toContain(
			'Missing in env LIVE_*, required (add them before deploying):\n  DATABASE_URL_UNPOOLED',
		);
		expect(repo.commands).not.toContain('npx migrate');

		const deploy = run({ LIVE_DATABASE_URL_UNPOOLED: 'postgres://live' });
		expect(await main(['deploy', 'app', '--yes'], deploy)).toBe(0);
		expect(repo.commands).toContain('npx migrate');
		expect(repo.environments[repo.commands.indexOf('npx migrate')]).toStrictEqual({
			DATABASE_URL: 'postgres://live',
		});
	});
});
