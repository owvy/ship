import { describe, expect, it } from 'vitest';

import type { EnvVariable } from './plugin.js';

import { planSync } from './sync.js';

const variable = (key: string, required = false): EnvVariable => ({ key, note: null, required });

describe('planSync', () => {
	it('creates, updates, leaves locked ones alone, and lists the rest without deleting', () => {
		const plan = planSync({
			ignore: ['BLOB_STORE_ID'],
			remote: [
				{ id: 'b1', key: 'B', lockedBecause: null },
				{ id: 'c1', key: 'C', lockedBecause: 'shared by production, preview' },
				{ id: 'x1', key: 'OLD', lockedBecause: null },
				{ id: 'x2', key: 'BLOB_STORE_ID', lockedBecause: null },
			],
			values: new Map([
				['A', 'a'],
				['B', 'b'],
				['C', 'c'],
				['D', ''],
			]),
			variables: [variable('A'), variable('B'), variable('C'), variable('D', true), variable('E')],
		});
		expect(plan.create.map(({ variable: { key } }) => key)).toStrictEqual(['A']);
		expect(plan.update).toStrictEqual([{ id: 'b1', value: 'b', variable: variable('B') }]);
		expect(plan.locked).toStrictEqual([{ key: 'C', reason: 'shared by production, preview' }]);
		expect(plan.missing.map(({ key }) => key)).toStrictEqual(['D', 'E']);
		expect(plan.undeclared).toStrictEqual(['OLD']);
		// Without dates every key the target holds is written again.
		expect(plan.changed).toStrictEqual([]);
		expect(plan.unchanged).toStrictEqual([]);
	});

	it('leaves out keys the target got after they last changed in the source', () => {
		const at = (day: number): Date => new Date(Date.UTC(2026, 11, day));
		const plan = planSync({
			editedAt: new Map([
				['CHANGED', at(10)],
				['SAME_TIME', at(10)],
				['UNCHANGED', at(10)],
				['UNDATED_THERE', at(10)],
				['LOCKED', at(10)],
				['NEW', at(10)],
			]),
			ignore: [],
			remote: [
				{ id: 'c', key: 'CHANGED', lockedBecause: null, writtenAt: at(9) },
				{ id: 's', key: 'SAME_TIME', lockedBecause: null, writtenAt: at(10) },
				{ id: 'u', key: 'UNCHANGED', lockedBecause: null, writtenAt: at(11) },
				{ id: 't', key: 'UNDATED_THERE', lockedBecause: null, writtenAt: null },
				{ id: 'h', key: 'UNDATED_HERE', lockedBecause: null, writtenAt: at(11) },
				{ id: 'o', key: 'OLD_TARGET', lockedBecause: null },
				{ id: 'l', key: 'LOCKED', lockedBecause: 'shared by production, preview', writtenAt: at(11) },
			],
			values: new Map(
				['CHANGED', 'SAME_TIME', 'UNCHANGED', 'UNDATED_THERE', 'UNDATED_HERE', 'OLD_TARGET', 'LOCKED', 'NEW'].map(
					(key) => [key, key.toLowerCase()],
				),
			),
			variables: [
				'CHANGED',
				'SAME_TIME',
				'UNCHANGED',
				'UNDATED_THERE',
				'UNDATED_HERE',
				'OLD_TARGET',
				'LOCKED',
				'NEW',
			].map((key) => variable(key)),
		});
		expect(plan.unchanged).toStrictEqual(['UNCHANGED']);
		expect(plan.changed).toStrictEqual(['CHANGED', 'SAME_TIME']);
		expect(plan.update).toStrictEqual(
			[
				['c', 'CHANGED'],
				['s', 'SAME_TIME'],
				['t', 'UNDATED_THERE'],
				['h', 'UNDATED_HERE'],
				['o', 'OLD_TARGET'],
			].map(([id = '', key = '']) => ({ id, value: key.toLowerCase(), variable: variable(key) })),
		);
		expect(plan.create.map(({ variable: { key } }) => key)).toStrictEqual(['NEW']);
		expect(plan.locked).toStrictEqual([{ key: 'LOCKED', reason: 'shared by production, preview' }]);
	});
});
