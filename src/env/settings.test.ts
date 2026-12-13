import { describe, expect, it } from 'vitest';

import type { EnvSource, EnvTarget } from './plugin.js';

import { parseConfig } from '../config.js';
import { variablesFor } from './settings.js';

const source: EnvSource = { describe: () => 'here', name: 'Test', read: async () => new Map() };
const target: EnvTarget = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };

describe('envSource, syncEnv and envVariables', () => {
	it('adds what the source holds to the declared variables', () => {
		const { env } = parseConfig(
			{
				envSource: source,
				envVariables: {
					APP_KEY: { note: 'Never change it.', required: true },
					PUBLIC_ID: { secret: false },
					WEBHOOK_SECRET: { only: ['production'], required: ['production'] },
				},
				syncEnv: target,
			},
			'a/b',
		);
		expect(env?.source).toBe(source);
		expect(env?.target).toBe(target);
		const settings = env ?? { source, target: null, variables: [] };
		expect(variablesFor(settings, 'demo', ['ZETA', 'APP_KEY', 'WEBHOOK_SECRET', 'ALPHA'])).toStrictEqual([
			{ key: 'APP_KEY', note: 'Never change it.', required: true, secret: true },
			{ key: 'PUBLIC_ID', note: null, required: false, secret: false },
			{ key: 'ALPHA', note: null, required: false, secret: true },
			{ key: 'ZETA', note: null, required: false, secret: true },
		]);
		expect(variablesFor(settings, 'production', []).at(-1)).toStrictEqual({
			key: 'WEBHOOK_SECRET',
			note: null,
			required: true,
			secret: true,
		});
		expect(parseConfig({}, 'a/b').env).toBeNull();
	});

	it('refuses what is not a plugin or a variable', () => {
		expect(() => parseConfig({ syncEnv: target }, 'a/b')).toThrow('need "ship.envSource"');
		expect(() => parseConfig({ envSource: {} }, 'a/b')).toThrow('"ship.envSource" must be a source plugin');
		expect(() => parseConfig({ envSource: source, syncEnv: {} }, 'a/b')).toThrow(
			'"ship.syncEnv" must be a target plugin',
		);
		expect(() => parseConfig({ envSource: source, envVariables: { 'A-B': {} } }, 'a/b')).toThrow(
			'invalid variable name "A-B"',
		);
		expect(() => parseConfig({ envSource: source, envVariables: { A: { only: 'app' } } }, 'a/b')).toThrow(
			'"ship.envVariables.A.only" must be a list of names.',
		);
	});
});
