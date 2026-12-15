import { describe, expect, it } from 'vitest';

import { closest, errorText, lines, plural, unique } from './text.js';

describe('text helpers', () => {
	it('splits output into lines, with none for empty output', () => {
		expect(lines('')).toStrictEqual([]);
		expect(lines('a\nb')).toStrictEqual(['a', 'b']);
		expect(lines('\n')).toStrictEqual(['', '']);
	});

	it('keeps each value once, in the order first seen', () => {
		expect(unique([3, 1, 3, 2, 1])).toStrictEqual([3, 1, 2]);
		const items = [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
			{ id: 1, name: 'c' },
		];
		expect(unique(items, (item) => item.id).map((item) => item.name)).toStrictEqual(['a', 'b']);
		expect(unique(items).map((item) => item.name)).toStrictEqual(['a', 'b', 'c']);
	});

	it('counts and words an amount', () => {
		expect([plural(0, 'file', 'files'), plural(1, 'file', 'files'), plural(2, 'file', 'files')]).toStrictEqual([
			'0 files',
			'1 file',
			'2 files',
		]);
		expect([errorText(new Error('broke')), errorText('plain'), errorText(42)]).toStrictEqual(['broke', 'plain', '42']);
	});
});

describe('closest', () => {
	it('suggests a name up to three edits away, and the nearest first', () => {
		expect(closest('kitten', ['sitting'])).toBe('sitting');
		expect(closest('kitten', ['sittings'])).toBeNull();
		expect(closest('deploy', ['delpoy', 'deploys'])).toBe('deploys');
		expect(closest('envs', ['environments', 'env'])).toBe('env');
		expect(closest('x', [])).toBeNull();
	});

	it('counts letters added to or removed from an empty word', () => {
		expect(closest('', ['abc'])).toBe('abc');
		expect(closest('', ['abcd'])).toBeNull();
		expect(closest('abc', [''])).toBe('');
		expect(closest('abcd', [''])).toBeNull();
	});
});
