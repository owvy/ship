import { describe, expect, it } from 'vitest';

import type { EnvSource, EnvTarget } from './plugin.js';

import { parseConfig } from '../config.js';
import { variablesFor } from './settings.js';

const source: EnvSource = { describe: () => 'here', name: 'Test', read: async () => new Map() };
const target: EnvTarget = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };

describe('env plugins and envVariables', () => {
	it('adds what the source holds to the declared variables', () => {
		const config = parseConfig(
			{
				environments: { production: { envFrom: source, envTo: target } },
				envVariables: {
					APP_KEY: { note: 'Never change it.', required: true },
					PUBLIC_ID: { secret: false },
					WEBHOOK_SECRET: { required: ['production'] },
				},
			},
			'a/b',
		);
		expect(config.environments['production']?.envFrom).toBe(source);
		expect(config.environments['production']?.envTo).toBe(target);
		expect(variablesFor(config.envVariables, 'demo', ['ZETA', 'APP_KEY', 'ALPHA'])).toStrictEqual([
			{ key: 'APP_KEY', note: 'Never change it.', required: true, secret: true },
			{ key: 'PUBLIC_ID', note: null, required: false, secret: false },
			{ key: 'WEBHOOK_SECRET', note: null, required: false, secret: true },
			{ key: 'ALPHA', note: null, required: false, secret: true },
			{ key: 'ZETA', note: null, required: false, secret: true },
		]);
		expect(variablesFor(config.envVariables, 'production', []).at(-1)).toStrictEqual({
			key: 'WEBHOOK_SECRET',
			note: null,
			required: true,
			secret: true,
		});
	});

	it('refuses what is not a plugin or a variable', () => {
		expect(() => parseConfig({ environments: { app: { env: source } } }, 'a/b')).toThrow(
			'"ship.environments.app.env" is not an option. Where its variables come from is envFrom',
		);
		expect(() => parseConfig({ environments: { app: { envFrom: {} } } }, 'a/b')).toThrow(
			'"ship.environments.app.envFrom" must be a plugin, such as onePassword({ ... }).',
		);
		expect(() => parseConfig({ environments: { app: { envTo: source } } }, 'a/b')).toThrow(
			'"ship.environments.app.envTo" must be a plugin, such as vercel({ ... }).',
		);
		expect(() => parseConfig({ envVariables: { 'A-B': {} } }, 'a/b')).toThrow(
			'"ship.envVariables.A-B" is not a valid variable name.',
		);
		expect(() => parseConfig({ envVariables: { A: { required: 'app' } } }, 'a/b')).toThrow(
			'"ship.envVariables.A.required" must be true, false or a list of environments.',
		);
		expect(() =>
			parseConfig(
				{ environments: { production: { deploy: 'x' } }, envVariables: { A: { required: ['prod'] } } },
				'a/b',
			),
		).toThrow('"ship.envVariables.A.required" names "prod", which is not an environment. Use production.');
		expect(() => parseConfig({ envVariables: { A: { requird: true } } }, 'a/b')).toThrow(
			'"ship.envVariables.A.requird" is not an option. Did you mean "required"?',
		);
		expect(() => parseConfig({ envVariables: { A: true } }, 'a/b')).toThrow('"ship.envVariables.A" must be an object');
	});
});
