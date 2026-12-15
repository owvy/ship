import type { PluginContext } from './plugin.js';

import {
	describeSharedKey,
	groupedKeys,
	isKeyPlace,
	isKeyReference,
	isTarget,
	readSharedKey,
	sharedPlaceOf,
	sourceOf,
	variablesFor,
} from './keys.js';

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

	it('dates each key by the place it is read from, and only for a source that can say', async () => {
		const edited: Readonly<Record<string, Date>> = {
			Global: new Date('2026-12-01T00:00:00Z'),
			Live: new Date('2026-12-14T00:00:00Z'),
		};
		const asked: string[] = [];
		const source = sourceOf(
			groupedKeys({
				describe: (place) => place,
				keys: { A: {}, B: {} },
				lastEdited: async (_context, place) => {
					asked.push(place);
					return edited[place] ?? null;
				},
				name: 'Vault',
				places: ['Live', 'Preview'],
				read: async () => new Map(),
				shared: { keys: { SHARED: {} }, place: 'Global' },
			}),
		);
		await expect(source.editedAt?.(context, 'Live')).resolves.toStrictEqual(
			new Map([
				['A', edited['Live']],
				['B', edited['Live']],
				['SHARED', edited['Global']],
			]),
		);
		// Preview has no date; the shared place isn't one an environment picks.
		await expect(source.editedAt?.(context, 'Preview')).resolves.toStrictEqual(new Map([['SHARED', edited['Global']]]));
		await expect(source.editedAt?.(context, 'Global')).resolves.toStrictEqual(new Map([['SHARED', edited['Global']]]));
		expect(asked).toStrictEqual(['Live', 'Global', 'Preview', 'Global', 'Global']);
		expect(sourceOf(grouped(null, [])).editedAt).toBeUndefined();

		// Without shared keys only the picked place is asked.
		asked.length = 0;
		const unshared = sourceOf(
			groupedKeys({
				describe: (place) => place,
				keys: { A: {} },
				lastEdited: async (_context, place) => {
					asked.push(place);
					return edited[place] ?? null;
				},
				name: 'Vault',
				places: ['Live'],
				read: async () => new Map(),
				shared: null,
			}),
		);
		await expect(unshared.editedAt?.(context, 'Live')).resolves.toStrictEqual(new Map([['A', edited['Live']]]));
		expect(asked).toStrictEqual(['Live']);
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

/** A source with the key A per place and SHARED in the place Global, recording each place read. */
function withShared(reads: string[], values: ReadonlyMap<string, string> = new Map([['SHARED', 'everywhere']])) {
	return groupedKeys({
		describe: (place) => `vault/${place}`,
		keys: { A: {} },
		name: 'Vault',
		places: ['Live'],
		read: async (_context, place) => {
			reads.push(place);
			return values;
		},
		shared: { keys: { SHARED: {} }, place: 'Global' },
	});
}

describe('shared keys', () => {
	it('says which keys are shared, and reads one from the shared place', async () => {
		const reads: string[] = [];
		const keys = withShared(reads);
		const source = sourceOf(keys);
		expect(source.shared).toStrictEqual({ keys: ['SHARED'], place: 'Global' });
		expect(source.describe('Global')).toBe('vault/Global');
		expect(sharedPlaceOf(keys.SHARED)).toBe('Global');
		expect(sharedPlaceOf(keys.A)).toBeNull();
		expect(describeSharedKey(keys.SHARED)).toBe('keys.SHARED (vault/Global)');
		expect(describeSharedKey(keys.A)).toBe('keys.A (not a shared key)');
		await expect(readSharedKey(context, keys.SHARED)).resolves.toBe('everywhere');
		expect(reads).toStrictEqual(['Global']);
	});

	it('refuses a key that is not shared, and a shared key without a value', async () => {
		await expect(readSharedKey(context, withShared([]).A)).rejects.toThrow(
			'keys.A is not a shared key: list it in shared.keys.',
		);
		expect(sourceOf(grouped(null, [])).shared).toBeNull();
		for (const values of [new Map(), new Map([['SHARED', '']])]) {
			await expect(readSharedKey(context, withShared([], values).SHARED)).rejects.toThrow(
				'SHARED has no value in vault/Global.',
			);
		}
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
