// A pull request's release media: up to three screenshots or short clips,
// and an optional `release.md`, under `<changelog>/media/<number>/`. The
// release post shows them as that pull request's reply in its Slack thread.
// The limits keep the post quick to skim and the repository small.

/** The release note's file name inside a media folder. */
export const releaseNoteName = 'release.md';

/** The most pictures and clips one pull request may post. */
export const maxMediaFiles = 3;

/** The largest file of each kind, in bytes. */
const maxBytes = { clip: 5_000_000, image: 1_000_000 } as const;

/** The release note's limits: a short headline and a few short bullets. */
const releaseNoteLimits = { bulletLength: 100, bullets: 3, headlineLength: 60 } as const;

/** A release note: an optional headline and its bullets, without markers. */
export interface ReleaseNote {
	readonly bullets: readonly string[];
	readonly headline: string | null;
}

/** A media file as the checks need it: its name and size in bytes. */
export interface MediaFile {
	readonly name: string;
	readonly size: number;
}

const mediaKinds: Readonly<Record<string, keyof typeof maxBytes>> = {
	'.gif': 'clip',
	'.jpeg': 'image',
	'.jpg': 'image',
	'.mov': 'clip',
	'.mp4': 'clip',
	'.png': 'image',
	'.webp': 'image',
};

/** Pull request `pullNumber`'s media folder, relative to the repository. */
export const mediaDirectory = (directory: string, pullNumber: number | string): string =>
	`${directory}/media/${String(pullNumber)}`;

/** "image", "clip", or null for a file Slack wouldn't show inline. */
export function mediaKind(name: string): keyof typeof maxBytes | null {
	const extension = /\.[^.]+$/.exec(name.toLowerCase())?.[0];
	return extension === undefined ? null : (mediaKinds[extension] ?? null);
}

const megabytes = (size: number): string => `${(size / 1_000_000).toFixed(1)} MB`;

/** Why one media file can't be posted, or null when it can. */
function fileProblem({ name, size }: MediaFile): string | null {
	const kind = mediaKind(name);
	if (kind === null) {
		return `${name}: use ${Object.keys(mediaKinds).join(', ')} (Slack shows those inline).`;
	}

	const limit = maxBytes[kind];
	const what = kind === 'clip' ? 'a clip' : 'an image';
	return size > limit ? `${name} is ${megabytes(size)}; keep ${what} under ${megabytes(limit)}.` : null;
}

/** Why these media files can't be posted, as messages; empty when they can. */
export const mediaProblems = (files: readonly MediaFile[]): string[] => [
	...(files.length > maxMediaFiles ? [`Keep at most ${maxMediaFiles} files (found ${files.length}).`] : []),
	...files.map(fileProblem).filter((problem) => problem !== null),
];

const noteLines = (source: string): string[] =>
	source
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '');

/** A release note's optional `# Headline` and its `- ` bullets. */
export function readReleaseNote(source: string): ReleaseNote {
	const lines = noteLines(source);
	const first = lines[0];
	return {
		bullets: lines.filter((line) => line.startsWith('- ')).map((line) => line.slice(2).trim()),
		headline: first?.startsWith('# ') === true ? first.slice(2).trim() : null,
	};
}

/** The rules a release note follows: each gives its problem, or null when the note keeps it. */
const releaseNoteRules: readonly ((note: ReleaseNote, lines: readonly string[]) => string | null)[] = [
	(_, lines) => {
		const stray = lines.find((line, index) => !line.startsWith('- ') && !(index === 0 && line.startsWith('# ')));
		return stray === undefined ? null : `Use an optional "# Headline" first, then "- " bullets; found: ${stray}`;
	},
	({ bullets, headline }) =>
		headline === null && bullets.length === 0 ? 'Add a headline or at least one bullet.' : null,
	({ headline }) =>
		headline !== null && headline.length > releaseNoteLimits.headlineLength
			? `Keep the headline to at most ${releaseNoteLimits.headlineLength} characters: ${headline}`
			: null,
	({ bullets }) =>
		bullets.length > releaseNoteLimits.bullets
			? `Keep at most ${releaseNoteLimits.bullets} bullets (found ${bullets.length}).`
			: null,
	({ bullets }) => {
		const long = bullets.find((bullet) => bullet.length > releaseNoteLimits.bulletLength);
		return long === undefined
			? null
			: `Keep each bullet to at most ${releaseNoteLimits.bulletLength} characters: ${long}`;
	},
	(_, lines) => {
		const markup = lines.find((line) => /\]\(|<\/?[a-z]/i.test(line));
		return markup === undefined ? null : `Keep it plain text (no links or HTML): ${markup}`;
	},
];

/** Why a release note can't be posted, as messages; empty when it can. */
export function releaseNoteProblems(source: string): string[] {
	const note = readReleaseNote(source);
	const lines = noteLines(source);
	return releaseNoteRules.map((rule) => rule(note, lines)).filter((problem) => problem !== null);
}
