import { describe, expect, it } from 'vitest';

import { CommandError } from './errors.js';
import { isRecord, nonEmpty } from './json.js';

describe('json helpers', () => {
	it('tells objects from arrays, null and plain values', () => {
		expect([{}, { a: 1 }].map(isRecord)).toStrictEqual([true, true]);
		expect([null, undefined, [], 'text', 3, true].map(isRecord)).toStrictEqual([
			false,
			false,
			false,
			false,
			false,
			false,
		]);
	});

	it('keeps only strings with something in them', () => {
		expect([nonEmpty('a'), nonEmpty(' ')]).toStrictEqual(['a', ' ']);
		expect([nonEmpty(''), nonEmpty(1), nonEmpty(null), nonEmpty(undefined)]).toStrictEqual([
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	it('names its own errors', () => {
		const error = new CommandError('Nothing to deploy.');
		expect([error.name, error.message, error instanceof Error]).toStrictEqual([
			'CommandError',
			'Nothing to deploy.',
			true,
		]);
	});
});
