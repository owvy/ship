// A pull request's release media: up to a few screenshots or short clips,
// and an optional `release.md`, under `<changelog>/media/<number>/`. The
// release post shows them as that pull request's reply in its Slack thread.

import type { ShipConfig } from './config.js';

/** The release note's file name inside a media folder. */
export const releaseNoteName = 'release.md';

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

const mediaKinds: Readonly<Record<string, 'clip' | 'image'>> = {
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
export function mediaKind(name: string): 'clip' | 'image' | null {
	const extension = /\.[^.]+$/.exec(name.toLowerCase())?.[0];
	return extension === undefined ? null : (mediaKinds[extension] ?? null);
}

const megabytes = (size: number): string => `${(size / 1_000_000).toFixed(1)} MB`;

/** Why these media files can't be posted, as messages; empty when they can. */
export function mediaProblems(files: readonly MediaFile[], limits: ShipConfig['media']): string[] {
	const problems: string[] = [];
	if (files.length > limits.maxFiles) {
		problems.push(`Keep at most ${limits.maxFiles} files (found ${files.length}).`);
	}

	for (const { name, size } of files) {
		const kind = mediaKind(name);
		if (kind === null) {
			problems.push(`${name}: use ${Object.keys(mediaKinds).join(', ')} (Slack shows those inline).`);
			continue;
		}

		const limit = kind === 'clip' ? limits.maxClipBytes : limits.maxImageBytes;
		if (size > limit) {
			problems.push(
				`${name} is ${megabytes(size)}; keep ${kind === 'clip' ? 'a clip' : 'an image'} under ${megabytes(limit)}.`,
			);
		}
	}

	return problems;
}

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

/** Why a release note can't be posted, as messages; empty when it can. */
export function releaseNoteProblems(source: string, limits: ShipConfig['releaseNote']): string[] {
	const lines = noteLines(source);
	const { bullets, headline } = readReleaseNote(source);
	const problems: string[] = [];
	const stray = lines.find((line, index) => !line.startsWith('- ') && !(index === 0 && line.startsWith('# ')));
	if (stray !== undefined) {
		problems.push(`Use an optional "# Headline" first, then "- " bullets; found: ${stray}`);
	}

	if (headline === null && bullets.length === 0) {
		problems.push('Add a headline or at least one bullet.');
	}

	if (headline !== null && headline.length > limits.maxHeadlineLength) {
		problems.push(`Keep the headline to at most ${limits.maxHeadlineLength} characters: ${headline}`);
	}

	if (bullets.length > limits.maxBullets) {
		problems.push(`Keep at most ${limits.maxBullets} bullets (found ${bullets.length}).`);
	}

	const long = bullets.find((bullet) => bullet.length > limits.maxBulletLength);
	if (long !== undefined) {
		problems.push(`Keep each bullet to at most ${limits.maxBulletLength} characters: ${long}`);
	}

	const markup = lines.find((line) => /\]\(|<\/?[a-z]/i.test(line));
	if (markup !== undefined) {
		problems.push(`Keep it plain text (no links or HTML): ${markup}`);
	}

	return problems;
}
