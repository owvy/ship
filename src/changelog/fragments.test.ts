import {
	buildHistory,
	emptyHistory,
	foreignFragmentChanges,
	historyEntriesMarker,
	isPullNumber,
	pendingPullNumbers,
	readActions,
	updateHistory,
	validateChangelogFragment,
} from './fragments.js';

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
		expect(validateChangelogFragment('- a\n- b', 2)).toStrictEqual([]);
		expect(validateChangelogFragment('- Prices under 10 < 20 now.', 5)).toStrictEqual([]);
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
		expect(validateChangelogFragment('- An <img src=x> here', 5)).toStrictEqual([
			'Keep bullets plain text (no links, images, or HTML); found: - An <img src=x> here',
		]);
	});
});

describe('readActions', () => {
	it('reads what each "Action needed:" bullet asks for, bold or not', () => {
		expect(
			readActions([
				'- Added a page.',
				'- Action needed: set EMAIL_FROM.',
				'- **Action needed:** run the script',
				'- **action needed**: tell support  ',
				'- Action needed:',
				'- No action needed: it is automatic.',
				'Action needed: not a bullet',
			]),
		).toStrictEqual(['set EMAIL_FROM.', 'run the script', 'tell support']);
	});

	it('refuses an empty action at review time, but still records a merged one', () => {
		expect(validateChangelogFragment('- Action needed: \n', 5)).toStrictEqual([
			'Say what to do after "Action needed:".',
		]);
		expect(validateChangelogFragment('- Action needed: \n', null)).toStrictEqual([]);
		expect(validateChangelogFragment('- Action needed: set EMAIL_FROM\n', 5)).toStrictEqual([]);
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
		expect(result.changed).toBe(true);
		expect(result.history).toContain(
			`## 2026-01-01\n\n### [Same day](${pullUrl(8)})\n\n- First summary.\n- Second summary.\n### [Older PR]`,
		);
	});

	it('trims the title and the bullets, and escapes backslashes in the title', () => {
		const result = updateHistory(history, {
			fragment: '- Spaces after.   \r\n\r\n- Next.',
			mergedAt: '2026-02-03T10:00:00Z',
			pullUrl: pullUrl(9),
			title: '  Path a\\b  ',
		});
		expect(result.history).toContain(`### [Path a\\\\b](${pullUrl(9)})\n\n- Spaces after.\n- Next.\n`);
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

describe('buildHistory', () => {
	it('adds merged fragments oldest first and skips open ones', () => {
		const result = buildHistory(emptyHistory(), {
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
		expect(result.added).toStrictEqual([
			{ alreadyRecorded: false, number: 2 },
			{ alreadyRecorded: false, number: 3 },
		]);
		expect(result.failed).toStrictEqual([
			{ message: 'Only "- " summary bullets are allowed; found: not a bullet', number: 5 },
		]);
		expect(result.history.indexOf('[Three]')).toBeLessThan(result.history.indexOf('[Two]'));
	});

	it('orders merges at the same time by number, and reports what it cannot add', () => {
		const sameTime = '2026-03-01T09:00:00Z';
		const result = buildHistory(emptyHistory(), {
			fragments: new Map([
				[12, '- Twelve.'],
				[11, '- Eleven.'],
				[13, '- Thirteen.'],
				[14, 'Not a bullet.\n- See [docs](https://x.y)'],
				[15, '- Fifteen.'],
				[16, '- Sixteen.'],
			]),
			pullUrl,
			pulls: new Map([
				[11, { merged: true, mergedAt: sameTime, title: 'Eleven' }],
				[12, { merged: true, mergedAt: sameTime, title: 'Twelve' }],
				[13, { merged: true, mergedAt: 'yesterday', title: 'Thirteen' }],
				[14, { merged: true, mergedAt: sameTime, title: 'Fourteen' }],
				[15, { merged: true, mergedAt: null, title: 'Fifteen' }],
			]),
		});
		expect(result.added.map(({ number }) => number)).toStrictEqual([11, 12]);
		expect(result.history.indexOf('[Twelve]')).toBeLessThan(result.history.indexOf('[Eleven]'));
		expect(result.failed).toStrictEqual([
			{ message: 'Invalid merge time: yesterday', number: 13 },
			{
				message: [
					'Only "- " summary bullets are allowed; found: Not a bullet.',
					'Keep bullets plain text (no links, images, or HTML); found: - See [docs](https://x.y)',
				].join('\n'),
				number: 14,
			},
		]);
		expect(result.skipped).toStrictEqual([
			{ number: 15, reason: 'not merged' },
			{ number: 16, reason: 'not merged' },
		]);
	});
});

describe('fragment files', () => {
	it('lists pending pull request numbers in order', () => {
		expect(pendingPullNumbers(['12.md', '3.md', '.gitkeep', 'notes.md', 'x4.md', '5.md.orig'])).toStrictEqual([3, 12]);
		expect(['42', '007'].map(isPullNumber)).toStrictEqual([true, true]);
		expect(['', '4a', 'a4', '-1', undefined].map(isPullNumber)).toStrictEqual([false, false, false, false, false]);
	});

	it("finds changes to other pull requests' fragments", () => {
		expect(
			foreignFragmentChanges('changelog', 7, ['changelog/pending/7.md', 'changelog/pending/6.md', 'src/a.ts']),
		).toStrictEqual(['changelog/pending/6.md']);
	});

	it("lets the pull request that runs init add the pending folder's .gitkeep", () => {
		expect(
			foreignFragmentChanges('notes', 7, [
				'notes/pending/.gitkeep',
				'notes/pending/7.md',
				'changelog/pending/.gitkeep',
			]),
		).toStrictEqual([]);
		expect(
			foreignFragmentChanges('notes', 7, ['notes/pending/.gitkeep.md', 'notes/pending/sub/.gitkeep']),
		).toStrictEqual(['notes/pending/.gitkeep.md', 'notes/pending/sub/.gitkeep']);
	});
});
