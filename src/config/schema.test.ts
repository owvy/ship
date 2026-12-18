import { describe, expect, it } from 'vitest';
import * as z from 'zod/mini';

import { parseConfig } from './config.js';
import { ConfigError, configProblem, parseWith } from './schema.js';

/** The message parseConfig throws for `source`. */
function problem(source: unknown): string {
	try {
		parseConfig(source, 'a/b');
	} catch (error) {
		expect(error).toBeInstanceOf(ConfigError);
		return (error as ConfigError).message;
	}

	throw new Error('parseConfig accepted it');
}

describe('config errors', () => {
	it('lists the options after an unknown one, with a guess only when one is close', () => {
		expect(problem({ slack: {} })).toBe(
			'ship.config.ts: "slack" is not an option. Options: changelog, defaultBranch, environments, github, notify, warnWhenChanged.',
		);
		expect(problem({ defaultBrnch: 'main' })).toBe(
			'ship.config.ts: "defaultBrnch" is not an option. Did you mean "defaultBranch"? Options: changelog, defaultBranch, environments, github, notify, warnWhenChanged.',
		);
	});

	it('shows what a record should look like', () => {
		expect(problem({ environments: [] })).toBe(
			`ship.config.ts: "environments" must be an object, such as { production: { deploy: 'npm run deploy' } }.`,
		);
		expect(problem({ environments: { app: { deploy: { env: 'y', run: 'x' } } } })).toBe(
			`ship.config.ts: "environments.app.deploy[0].env" must be an object, such as { DATABASE_URL: 'op://Acme/Live/DATABASE_URL' }.`,
		);
		expect(problem({ environments: { 'Bad Name': {} } })).toBe(
			'ship.config.ts: "environments.Bad Name" may only use letters, digits, "-" and "_".',
		);
	});

	it('words a problem no schema has words for', () => {
		expect(() => parseWith(z.number(), 'x')).toThrow(new ConfigError('ship.config.ts: the config must be number.'));
		expect(() => parseWith(z.string().check(z.minLength(2)), 'a', ['notify', 'slack'])).toThrow(
			new ConfigError('ship.config.ts: "notify.slack" is not valid.'),
		);
		expect(() => parseWith(z.array(z.number()), [1, 'x'], ['list'])).toThrow(
			new ConfigError('ship.config.ts: "list[1]" must be number.'),
		);
		expect(parseWith(z.number(), 3)).toBe(3);
	});

	it('names the place of a problem found after parsing', () => {
		const error = configProblem(['environments', 'app', 'dependsOn', 0], 'is not an environment');
		expect([error.name, error.message]).toStrictEqual([
			'ConfigError',
			'ship.config.ts: "environments.app.dependsOn[0]" is not an environment.',
		]);
	});
});
