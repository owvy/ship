// Changelog fragments and the production history they are added into, free
// of I/O so the PR check and the post-merge build use the same rules.
//
// Every pull request adds `<changelog>/pending/<number>.md` with a few `- `
// bullets, reviewed with the change. Once it merges, `changelog build` writes them
// into `<changelog>/HISTORY.md` under the merge date, with the final title
// linked to the pull request, and deletes the fragment.

/** Where entries start in HISTORY.md; everything above it is left alone. */
export const historyEntriesMarker = '<!-- changelog:entries -->';

/** A merged or open pull request, as the build needs it. */
export interface PullRequest {
	readonly merged: boolean;
	/** ISO time of the merge, or null while open. */
	readonly mergedAt: string | null;
	readonly title: string;
}

/** What happened to each fragment in one build. */
export interface BuildResult {
	readonly failed: readonly { readonly message: string; readonly number: number }[];
	readonly added: readonly { readonly alreadyRecorded: boolean; readonly number: number }[];
	readonly history: string;
	readonly skipped: readonly { readonly number: number; readonly reason: string }[];
}

const bulletPattern = /^- \S/;

/** The fragment of pull request `pullNumber`, relative to the repository. */
export const fragmentPath = (directory: string, pullNumber: number | string): string =>
	`${directory}/pending/${String(pullNumber)}.md`;

/** The production history, relative to the repository. */
export const historyPath = (directory: string): string => `${directory}/HISTORY.md`;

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
 * pull request must never edit it.
 */
export function foreignFragmentChanges(
	directory: string,
	pullNumber: number | string,
	changedFiles: readonly string[],
): string[] {
	const own = fragmentPath(directory, pullNumber);
	return changedFiles.filter((file) => file.startsWith(`${directory}/pending/`) && file !== own);
}

/** A fragment's non-empty lines, without trailing spaces. */
export function readChangelogBullets(source: string): string[] {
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
	const errors: string[] = [];
	if (body.length === 0) {
		errors.push('Add at least one summary bullet.');
	}

	const nonBullet = body.find((line) => !bulletPattern.test(line));
	if (nonBullet !== undefined) {
		errors.push(`Only "- " summary bullets are allowed; found: ${nonBullet}`);
	}

	// Bullets are copied into HISTORY.md verbatim, so they stay plain text.
	const unsafe = body.find((line) => /\]\(|<\/?[a-z]/i.test(line));
	if (unsafe !== undefined) {
		errors.push(`Keep bullets plain text (no links, images, or HTML); found: ${unsafe}`);
	}

	if (maxBullets !== null && body.length > maxBullets) {
		errors.push(`Keep the summary concise: at most ${maxBullets} bullets (found ${body.length}).`);
	}

	return errors;
}

const escapeLinkLabel = (value: string): string =>
	value
		.replaceAll('\\', '\\\\')
		.replaceAll('[', String.raw`\[`)
		.replaceAll(']', String.raw`\]`);

/** One history entry: the title linked to its pull request, then its bullets. */
export function renderHistoryEntry(entry: {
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
	const failed: { message: string; number: number }[] = [];
	const added: { alreadyRecorded: boolean; number: number }[] = [];
	const skipped: { number: number; reason: string }[] = [];
	const merged: { mergedAt: string; number: number; title: string }[] = [];
	for (const number of fragments.keys()) {
		const pull = pulls.get(number);
		if (pull?.merged === true && pull.mergedAt !== null) {
			merged.push({ mergedAt: pull.mergedAt, number, title: pull.title });
		} else {
			skipped.push({ number, reason: 'not merged' });
		}
	}

	merged.sort((a, b) => {
		const byTime = Date.parse(a.mergedAt) - Date.parse(b.mergedAt);
		return byTime === 0 ? a.number - b.number : byTime;
	});
	let current = history;
	for (const { mergedAt, number, title } of merged) {
		try {
			const result = updateHistory(current, {
				fragment: fragments.get(number) ?? '',
				mergedAt,
				pullUrl: pullUrl(number),
				title,
			});
			current = result.history;
			added.push({ alreadyRecorded: !result.changed, number });
		} catch (error) {
			failed.push({ message: error instanceof Error ? error.message : String(error), number });
		}
	}

	return { failed, added, history: current, skipped };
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
