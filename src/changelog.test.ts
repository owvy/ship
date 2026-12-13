import {
	emptyHistory,
	foldFragments,
	foreignFragmentChanges,
	historyEntriesMarker,
	pendingPullNumbers,
	updateHistory,
	validateChangelogFragment,
} from './changelog.js';

const fragment = '- First summary.\n- Second summary.\n';
const pullUrl = (number: number) => `https://github.com/acme/app/pull/${number}`;
const history = [
	'# Production history',
	'',
	historyEntriesMarker,
	'',
	'## 2026-01-01',
	'',
	`### [Older PR](${pullUrl(1)})`,
	'',
	'- An older change.',
	'',
].join('\n');

describe('validateChangelogFragment', () => {
	it('accepts one to five bullets', () => {
		expect(validateChangelogFragment(fragment, 5)).toStrictEqual([]);
	});

	it('wants bullets only, in plain text, and not too many', () => {
		expect(validateChangelogFragment('', 5)).toStrictEqual(['Add at least one summary bullet.']);
		expect(validateChangelogFragment('A paragraph.', 5)).toStrictEqual([
			'Only "- " summary bullets are allowed; found: A paragraph.',
		]);
		expect(validateChangelogFragment('- See [docs](https://x.y)', 5)).toStrictEqual([
			'Keep bullets plain text (no links, images, or HTML); found: - See [docs](https://x.y)',
		]);
		expect(validateChangelogFragment('- a\n- b\n- c', 2)).toStrictEqual([
			'Keep the summary concise: at most 2 bullets (found 3).',
		]);
		expect(validateChangelogFragment('- a\n- b\n- c', null)).toStrictEqual([]);
	});
});

describe('updateHistory', () => {
	it('adds a new date section above older ones, with an escaped title', () => {
		const result = updateHistory(history, {
			fragment,
			mergedAt: '2026-02-03T10:00:00Z',
			pullUrl: pullUrl(7),
			title: 'Fix [beta] page',
		});
		expect(result.changed).toBe(true);
		expect(result.history).toContain(
			`${historyEntriesMarker}\n\n## 2026-02-03\n\n### [Fix \\[beta\\] page](${pullUrl(7)})\n\n- First summary.\n- Second summary.\n\n## 2026-01-01`,
		);
	});

	it('joins an existing section for the same date, newest first', () => {
		const result = updateHistory(history, {
			fragment,
			mergedAt: '2026-01-01T23:00:00Z',
			pullUrl: pullUrl(8),
			title: 'Same day',
		});
		expect(result.history).toContain(
			`## 2026-01-01\n\n### [Same day](${pullUrl(8)})\n\n- First summary.\n- Second summary.\n### [Older PR]`,
		);
	});

	it('leaves the history alone when the pull request is already in it', () => {
		expect(
			updateHistory(history, { fragment, mergedAt: '2026-01-01T00:00:00Z', pullUrl: pullUrl(1), title: 'x' }),
		).toStrictEqual({ changed: false, history });
	});

	it('needs the entries marker', () => {
		expect(() =>
			updateHistory('# History\n', { fragment, mergedAt: '2026-01-01T00:00:00Z', pullUrl: pullUrl(2), title: 'x' }),
		).toThrow(/has no <!-- changelog:entries --> line/);
	});
});

describe('foldFragments', () => {
	it('folds merged fragments oldest first and skips open ones', () => {
		const result = foldFragments(emptyHistory(), {
			fragments: new Map([
				[3, '- Third.'],
				[2, '- Second.'],
				[4, '- Open.'],
				[5, 'not a bullet'],
			]),
			pullUrl,
			pulls: new Map([
				[2, { merged: true, mergedAt: '2026-03-01T09:00:00Z', title: 'Two' }],
				[3, { merged: true, mergedAt: '2026-03-02T09:00:00Z', title: 'Three' }],
				[4, { merged: false, mergedAt: null, title: 'Four' }],
				[5, { merged: true, mergedAt: '2026-03-02T10:00:00Z', title: 'Five' }],
			]),
		});
		expect(result.skipped).toStrictEqual([{ number: 4, reason: 'not merged' }]);
		expect(result.folded).toStrictEqual([
			{ alreadyRecorded: false, number: 2 },
			{ alreadyRecorded: false, number: 3 },
		]);
		expect(result.failed).toStrictEqual([
			{ message: 'Only "- " summary bullets are allowed; found: not a bullet', number: 5 },
		]);
		expect(result.history.indexOf('[Three]')).toBeLessThan(result.history.indexOf('[Two]'));
	});
});

describe('fragment files', () => {
	it('lists pending pull request numbers in order', () => {
		expect(pendingPullNumbers(['12.md', '3.md', '.gitkeep', 'notes.md'])).toStrictEqual([3, 12]);
	});

	it("finds changes to other pull requests' fragments", () => {
		expect(
			foreignFragmentChanges('changelog', 7, ['changelog/pending/7.md', 'changelog/pending/6.md', 'src/a.ts']),
		).toStrictEqual(['changelog/pending/6.md']);
	});
});
