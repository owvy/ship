import { describe, expect, it } from 'vitest';

import { once } from './once.js';

describe('once', () => {
	it('makes the value on the first call only and gives it to every later call', () => {
		const made: number[] = [];
		const first = once((value: number) => {
			made.push(value);
			return value * 2;
		});
		expect([first(1), first(5), first(9)]).toStrictEqual([2, 2, 2]);
		expect(made).toStrictEqual([1]);
	});

	it('keeps a first result that is undefined', () => {
		const calls: string[] = [];
		const nothing = once(() => {
			calls.push('made');
		});
		nothing();
		nothing();
		expect(calls).toStrictEqual(['made']);
	});
});
