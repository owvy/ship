import type { PluginContext } from './plugin.js';

import { groupedKeys, isKeyPlace, isKeyReference, isTarget, sourceOf, variablesFor } from './keys.js';

const context: PluginContext = {
	env: {},
	exec: async () => '',
	fetch: async () => Response.json({}),
	readSecret: async () => '',
	rootDirectory: '/',
};

/** A grouped source whose places hold `values`, recording each place read. */
function grouped(shared: { readonly keys: Record<string, object>; readonly place: string } | null, reads: string[]) {
	const values: Readonly<Record<string, ReadonlyMap<string, string>>> = {
		Global: new Map([
			['SHARED', 'everywhere'],
			['A', 'not shared'],
		]),
		Live: new Map([
			['A', 'live'],
			['B', ''],
			['SHARED', 'not here'],
		]),
	};
	return groupedKeys({
		describe: (place) => `vault/${place}`,
		keys: { A: {}, B: {} },
		name: 'Vault',
		places: ['Live', 'Preview'],
		read: async (_context, place) => {
			reads.push(place);
			return values[place] ?? new Map();
		},
		shared,
	});
}

describe('groupedKeys', () => {
	it('reads the place an environment picks and the shared place, leaving out empty values', async () => {
		const reads: string[] = [];
		const source = sourceOf(grouped({ keys: { SHARED: {} }, place: 'Global' }, reads));
		expect(source.describe('Live')).toBe('vault/Live (shared: vault/Global)');
		await expect(source.read(context, 'Live')).resolves.toStrictEqual(
			new Map([
				['A', 'live'],
				['SHARED', 'everywhere'],
			]),
		);
		await expect(source.read(context, 'Elsewhere')).resolves.toStrictEqual(new Map([['SHARED', 'everywhere']]));
		expect(reads).toStrictEqual(['Live', 'Global', 'Global']);
		expect(source.problem()).toBeNull();
	});

	it('reads no shared place when it has no keys', async () => {
		const reads: string[] = [];
		for (const shared of [null, { keys: {}, place: 'Global' }]) {
			const source = sourceOf(grouped(shared, reads));
			expect(source.describe('Live')).toBe('vault/Live');
			await expect(source.read(context, 'Live')).resolves.toStrictEqual(new Map([['A', 'live']]));
		}

		expect(reads).toStrictEqual(['Live', 'Live']);
	});

	it('names keys listed twice, and a place named like a key', () => {
		expect(sourceOf(grouped({ keys: { A: {}, B: {} }, place: 'Global' }, [])).problem()).toBe(
			'lists A, B both in keys and in shared.keys. Keep each key in one of them',
		);
		expect(sourceOf(grouped({ keys: { Live: {} }, place: 'Global' }, [])).problem()).toBe(
			'has a place and a key both named Live. Rename one of them',
		);
	});
});

describe('key values', () => {
	it('tells targets, places and references from other values', () => {
		const target = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };
		expect(isTarget(target)).toBe(true);
		for (const value of [
			null,
			'Host',
			{ ...target, name: 1 },
			{ ...target, update: undefined },
			{ ...target, create: 'no' },
			{ ...target, list: undefined },
		]) {
			expect(isTarget(value)).toBe(false);
		}

		const keys = grouped(null, []);
		expect([
			isKeyPlace(keys.Live),
			isKeyPlace(keys['A']),
			isKeyPlace(null),
			isKeyPlace({ place: 'Live' }),
		]).toStrictEqual([true, false, false, false]);
		expect([
			isKeyReference(keys['A']),
			isKeyReference(keys.Live),
			isKeyReference(null),
			isKeyReference('A'),
		]).toStrictEqual([true, false, false, false]);
	});

	it('marks a key required for a place when it is required everywhere or there', () => {
		expect(
			variablesFor(
				[
					{ copy: true, key: 'A', note: null, required: true },
					{ copy: true, key: 'B', note: 'Why', required: false },
					{ copy: true, key: 'C', note: null, required: ['Live'] },
					{ copy: true, key: 'D', note: null, required: ['Preview'] },
				],
				'Live',
			).map(({ key, note, required }) => [key, note, required]),
		).toStrictEqual([
			['A', null, true],
			['B', 'Why', false],
			['C', null, true],
			['D', null, false],
		]);
	});
});
