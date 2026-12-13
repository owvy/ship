import { describe, expect, it } from 'vitest';

import type { EnvSource, EnvTarget } from './plugin.js';

import { parseConfig } from '../config.js';
import { variablesFor } from './settings.js';

const source: EnvSource = { describe: () => 'here', name: 'Test', read: async () => new Map() };
const target: EnvTarget = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };

describe('ship.env', () => {
	it('reads variables and settles them per environment', () => {
		const { env } = parseConfig(
			{
				env: {
					ignore: ['BLOB_STORE_ID'],
					source,
					target,
					variables: {
						APP_KEY: { note: 'Never change it.', required: true },
						PUBLIC_ID: { secret: false, shared: true },
						WEBHOOK_SECRET: { only: ['app'], required: ['app'] },
					},
				},
			},
			'a/b',
		);
		expect(env).not.toBeNull();
		const settings = env ?? { ignore: [], source, target: null, variables: [] };
		expect(settings.source).toBe(source);
		expect(settings.target).toBe(target);
		expect(settings.ignore).toStrictEqual(['BLOB_STORE_ID']);
		expect(variablesFor(settings, 'demo')).toStrictEqual([
			{ key: 'APP_KEY', note: 'Never change it.', required: true, secret: true, shared: false },
			{ key: 'PUBLIC_ID', note: null, required: false, secret: false, shared: true },
		]);
		expect(variablesFor(settings, 'app').at(-1)).toStrictEqual({
			key: 'WEBHOOK_SECRET',
			note: null,
			required: true,
			secret: true,
			shared: false,
		});
	});

	it('refuses what is not a plugin or a variable', () => {
		expect(() => parseConfig({ env: { variables: {} } }, 'a/b')).toThrow('"ship.env.source" must be a source plugin');
		expect(() => parseConfig({ env: { source, target: {}, variables: {} } }, 'a/b')).toThrow(
			'"ship.env.target" must be a target plugin',
		);
		expect(() => parseConfig({ env: { source, variables: { 'A-B': {} } } }, 'a/b')).toThrow(
			'invalid variable name "A-B"',
		);
		expect(() => parseConfig({ env: { source, variables: { A: { only: 'app' } } } }, 'a/b')).toThrow(
			'"ship.env.variables.A.only" must be a list of names.',
		);
	});
});
