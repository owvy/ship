// Changelog fragments and the production history they are added into, free
// of I/O so the PR check and the post-merge build use the same rules.
//
// Every pull request adds `<changelog>/pending/<number>.md` with a few `- `
// bullets, reviewed with the change. Once it merges, `changelog build` writes them
// into `<changelog>/HISTORY.md` under the merge date, with the final title
// linked to the pull request, and deletes the fragment.

import type { PullRequest } from '../lib/github.js';

import { errorText } from '../lib/text.js';

/** Where entries start in HISTORY.md; everything above it is left alone. */
export const historyEntriesMarker = '<!-- changelog:entries -->';

/** The most bullets a fragment may have at review time. */
export const maxFragmentBullets = 5;

/** What happened to each fragment in one build. */
export interface BuildResult {
	readonly added: readonly { readonly alreadyRecorded: boolean; readonly number: number }[];
	readonly failed: readonly { readonly message: string; readonly number: number }[];
	readonly history: string;
	readonly skipped: readonly { readonly number: number; readonly reason: string }[];
}

const bulletPattern = /^- \S/;

/** A bullet saying what people must do: `- Action needed: …`, bold or not. */
const actionPattern = /^- (?:\*\*)?action needed(?::\*\*|\*\*:|:)(?<action>.*)$/i;

/** Whether a bullet says what people must do. */
export const isAction = (bullet: string): boolean => actionPattern.test(bullet);

/** What the "Action needed:" bullets among `bullets` ask for, without the words themselves. */
export const readActions = (bullets: readonly string[]): string[] =>
	bullets
		.map((bullet) => actionPattern.exec(bullet.trim())?.groups?.['action']?.trim())
		.filter((action) => action !== undefined)
		.filter((action) => action !== '');

/** The fragment of pull request `pullNumber`, relative to the repository. */
export const fragmentPath = (directory: string, pullNumber: number | string): string =>
	`${directory}/pending/${String(pullNumber)}.md`;

/** The production history, relative to the repository. */
export const historyPath = (directory: string): string => `${directory}/HISTORY.md`;

/** Whether `value` is a pull request number, such as `42`. */
export const isPullNumber = (value: string | undefined): value is string => value !== undefined && /^\d+$/.test(value);

/** The pull request numbers of the fragments among `fileNames`, ascending. */
export function pendingPullNumbers(fileNames: readonly string[]): number[] {
	return fileNames
		.map((name) => /^(\d+)\.md$/.exec(name)?.[1])
		.filter((number) => number !== undefined)
		.map(Number)
		.toSorted((a, b) => a - b);
}

/**
 * The files under `<directory>/pending/` a pull request changes besides its
 * own fragment. A merged fragment is added as it was reviewed, so another
 * pull request must never edit it. The `.gitkeep` that `init` writes isn't a
 * fragment, so the pull request that sets ship up may add it.
 */
export function foreignFragmentChanges(
	directory: string,
	pullNumber: number | string,
	changedFiles: readonly string[],
): string[] {
	const own = fragmentPath(directory, pullNumber);
	const placeholder = `${directory}/pending/.gitkeep`;
	return changedFiles.filter(
		(file) => file.startsWith(`${directory}/pending/`) && file !== own && file !== placeholder,
	);
}

/** A fragment's non-empty lines, without trailing spaces. */
function readChangelogBullets(source: string): string[] {
	return source
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => line !== '');
}

/**
 * Why a fragment can't be merged, as messages; empty when it can. With
 * `maxBullets` null the count isn't checked (a merged fragment is recorded
 * as it was reviewed).
 */
export function validateChangelogFragment(source: string, maxBullets: number | null): string[] {
	const body = readChangelogBullets(source);
	const nonBullet = body.find((line) => !bulletPattern.test(line));
	// Bullets are copied into HISTORY.md verbatim, so they stay plain text.
	const unsafe = body.find((line) => /\]\(|<\/?[a-z]/i.test(line));
	const emptyAction = body.some((line) => actionPattern.exec(line)?.groups?.['action']?.trim() === '');
	return [
		...(emptyAction && maxBullets !== null ? ['Say what to do after "Action needed:".'] : []),
		...(body.length === 0 ? ['Add at least one summary bullet.'] : []),
		...(nonBullet === undefined ? [] : [`Only "- " summary bullets are allowed; found: ${nonBullet}`]),
		...(unsafe === undefined ? [] : [`Keep bullets plain text (no links, images, or HTML); found: ${unsafe}`]),
		...(maxBullets !== null && body.length > maxBullets
			? [`Keep the summary concise: at most ${maxBullets} bullets (found ${body.length}).`]
			: []),
	];
}

const escapeLinkLabel = (value: string): string =>
	value
		.replaceAll('\\', '\\\\')
		.replaceAll('[', String.raw`\[`)
		.replaceAll(']', String.raw`\]`);

/** One history entry: the title linked to its pull request, then its bullets. */
function renderHistoryEntry(entry: {
	readonly bullets: readonly string[];
	readonly pullUrl: string;
	readonly title: string;
}): string {
	return [`### [${escapeLinkLabel(entry.title.trim())}](${entry.pullUrl})`, '', ...entry.bullets].join('\n');
}

function mergedDate(mergedAt: string): string {
	const date = new Date(mergedAt);
	if (Number.isNaN(date.getTime())) {
		throw new TypeError(`Invalid merge time: ${mergedAt}`);
	}

	return date.toISOString().slice(0, 10);
}

/**
 * Adds one merged pull request to `history`, newest date first. Returns the
 * history unchanged (`changed: false`) when it already links that pull
 * request.
 */
export function updateHistory(
	history: string,
	entry: { readonly fragment: string; readonly mergedAt: string; readonly pullUrl: string; readonly title: string },
): { changed: boolean; history: string } {
	if (history.includes(`(${entry.pullUrl})`)) {
		return { changed: false, history };
	}

	const errors = validateChangelogFragment(entry.fragment, null);
	if (errors.length > 0) {
		throw new TypeError(errors.join('\n'));
	}

	const markerIndex = history.indexOf(historyEntriesMarker);
	if (markerIndex === -1) {
		throw new Error(`HISTORY.md has no ${historyEntriesMarker} line. Add it below the introduction.`);
	}

	const markerEnd = markerIndex + historyEntriesMarker.length;
	const before = history.slice(0, markerEnd);
	const entries = history.slice(markerEnd);
	const date = mergedDate(entry.mergedAt);
	const rendered = renderHistoryEntry({
		bullets: readChangelogBullets(entry.fragment),
		pullUrl: entry.pullUrl,
		title: entry.title,
	});
	const dated = /^\r?\n\r?\n## (?<date>\d{4}-\d{2}-\d{2})\r?\n/.exec(entries);
	if (dated?.groups?.['date'] === date) {
		const heading = dated[0];
		return { changed: true, history: `${before}${heading}\n${rendered}${entries.slice(heading.length)}` };
	}

	return { changed: true, history: `${before}\n\n## ${date}\n\n${rendered}${entries}` };
}

/**
 * Writes every merged fragment into `history`, oldest merge first. `pulls`
 * and `fragments` are keyed by pull request number; one not merged yet is
 * skipped, one that can't be added is reported and left for later.
 */
export function buildHistory(
	history: string,
	options: {
		readonly fragments: ReadonlyMap<number, string>;
		readonly pullUrl: (number: number) => string;
		readonly pulls: ReadonlyMap<number, PullRequest>;
	},
): BuildResult {
	const { fragments, pullUrl, pulls } = options;
	const numbers = fragments.keys().toArray();
	const merged = numbers
		.flatMap((number) => {
			const pull = pulls.get(number);
			return pull?.merged === true && pull.mergedAt !== null
				? { mergedAt: pull.mergedAt, number, title: pull.title }
				: [];
		})
		.toSorted((a, b) => {
			const byTime = Date.parse(a.mergedAt) - Date.parse(b.mergedAt);
			return byTime === 0 ? a.number - b.number : byTime;
		});
	const empty: BuildResult = {
		added: [],
		failed: [],
		history,
		skipped: numbers
			.filter((number) => merged.every((pull) => pull.number !== number))
			.map((number) => ({ number, reason: 'not merged' })),
	};
	return merged.reduce<BuildResult>((result, { mergedAt, number, title }) => {
		try {
			const updated = updateHistory(result.history, {
				fragment: fragments.get(number) ?? '',
				mergedAt,
				pullUrl: pullUrl(number),
				title,
			});
			return {
				...result,
				added: [...result.added, { alreadyRecorded: !updated.changed, number }],
				history: updated.history,
			};
		} catch (error) {
			return { ...result, failed: [...result.failed, { message: errorText(error), number }] };
		}
	}, empty);
}

/** A new HISTORY.md, for `owvy-ship init`. */
export function emptyHistory(): string {
	return `# Production history

A chronological record of what reached production. Merged pull requests are
grouped by their UTC merge date, newest first. Written only by
\`owvy-ship changelog build\`: add a fragment to \`pending/\` instead.

${historyEntriesMarker}
`;
}
