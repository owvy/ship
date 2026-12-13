import { describe, expect, it } from 'vitest';

import type { EnvVariable } from './plugin.js';

import { dotenvText, parseDotenv, planSync } from './plan.js';

const variable = (key: string, required = false): EnvVariable => ({ key, note: null, required, secret: true });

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
	});
});

describe('dotenvText and parseDotenv', () => {
	it('round-trip values, quoting the ones that need it', () => {
		const values = [
			{ value: 'postgres://u@h:5432/db', variable: variable('URL') },
			{ value: 'a b "c" \\ d\ne', variable: variable('TEXT') },
		];
		const text = dotenvText(values);
		expect(text).toBe(
			'# Written by owvy-ship env pull. Don\'t commit it.\nURL=postgres://u@h:5432/db\nTEXT="a b \\"c\\" \\\\ d\\ne"\n',
		);
		expect([...parseDotenv(text)]).toStrictEqual(values.map(({ value, variable: { key } }) => [key, value]));
	});

	it('reads export, single quotes and comments', () => {
		expect([...parseDotenv("# note\nexport A=1 # one\nB='$x # y'\nnot a line\n C = 3 \n")]).toStrictEqual([
			['A', '1'],
			['B', '$x # y'],
			['C', '3'],
		]);
	});
});
