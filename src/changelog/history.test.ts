import { emptyHistory, updateHistory } from './fragments.js';
import { readHistory } from './history.js';

const url = (number: number) => `https://github.com/acme/app/pull/${number}`;

describe('readHistory', () => {
	it('reads back what changelog build writes, newest first', () => {
		const add = (history: string, number: number, title: string, mergedAt: string) =>
			updateHistory(history, { fragment: `- Change ${number}.\n- More.\n`, mergedAt, pullUrl: url(number), title })
				.history;
		const first = add(emptyHistory(), 1, String.raw`Fix [brackets] and \ slashes`, '2026-01-01T10:00:00Z');
		const second = add(first, 2, 'Add a page', '2026-01-01T11:00:00Z');
		const history = add(second, 3, 'Add another', '2026-01-02T10:00:00Z');
		const bullets = (number: number) => [`- Change ${number}.`, '- More.'];
		expect(readHistory(history)).toStrictEqual([
			{ bullets: bullets(3), date: '2026-01-02', number: 3, title: 'Add another', url: url(3) },
			{ bullets: bullets(2), date: '2026-01-01', number: 2, title: 'Add a page', url: url(2) },
			{
				bullets: bullets(1),
				date: '2026-01-01',
				number: 1,
				title: String.raw`Fix [brackets] and \ slashes`,
				url: url(1),
			},
		]);
	});

	it('skips what it did not write, and is empty without entries', () => {
		expect(readHistory('')).toStrictEqual([]);
		expect(readHistory(emptyHistory())).toStrictEqual([]);
		expect(
			readHistory(
				`${emptyHistory()}\n\n## Older notes\n\n### [Not dated](${url(1)})\n\n- a\n\n## 2026-01-01\n\nBy hand.\n\n### No link\n\n- b\n\n### [Dated](${url(2)})\r\n\r\n- c  \r\nstray\r\n`,
			),
		).toStrictEqual([{ bullets: ['- c'], date: '2026-01-01', number: 2, title: 'Dated', url: url(2) }]);
	});
});
