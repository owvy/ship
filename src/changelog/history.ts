// Reads HISTORY.md back: the entries `changelog build` wrote.

import { historyEntriesMarker } from './fragments.js';

/** One merged pull request in HISTORY.md. */
export interface HistoryEntry {
	/** Its `- ` bullets, as they are in the file. */
	readonly bullets: readonly string[];
	/** The day it merged, `YYYY-MM-DD`. */
	readonly date: string;
	readonly number: number;
	readonly title: string;
	readonly url: string;
}

const dateHeading = /^## (?<date>\d{4}-\d{2}-\d{2})$/;
const entryHeading = /^### \[(?<title>.+)\]\((?<url>\S+\/pull\/(?<number>\d+))\)$/;

const unescapeLinkLabel = (label: string): string => label.replaceAll(/\\(?<escaped>[\\[\]])/g, '$<escaped>');

/** The entries of `history`, newest first as in the file. Anything else in it is skipped. */
export function readHistory(history: string): HistoryEntry[] {
	const [, entries = ''] = history.split(historyEntriesMarker, 2);
	return entries
		.split(/^(?=## )/m)
		.flatMap((day) => {
			const [first = '', ...rest] = day.split(/\r?\n(?=### )/);
			const date = dateHeading.exec(first.split(/\r?\n/, 1)[0] ?? '')?.groups?.['date'];
			return date === undefined ? [] : rest.map((entry) => ({ date, entry }));
		})
		.flatMap(({ date, entry }) => {
			const [heading = '', ...body] = entry.split(/\r?\n/);
			const { number, title = '', url = '' } = entryHeading.exec(heading.trim())?.groups ?? {};
			const bullets = body.map((line) => line.trimEnd()).filter((line) => line.startsWith('- '));
			return number === undefined
				? []
				: { bullets, date, number: Number(number), title: unescapeLinkLabel(title), url };
		});
}
