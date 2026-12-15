// The pull requests a deploy shipped, with the media each saved in this checkout.

import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { ShipConfig } from '../config/config.js';
import type { ShippedPullRequest } from './post.js';

import {
	mediaDirectory,
	mediaProblems,
	readReleaseNote,
	releaseNoteName,
	releaseNoteProblems,
} from '../changelog/media.js';
import { type SinceLastDeploy, sortCommitsSinceDeploy } from '../deploy/since.js';
import { repositoryFile } from '../lib/files.js';
import { errorText } from '../lib/text.js';

/** Where a warning goes, for what is left out of the post; the post goes on without it. */
export type Warn = (message: string) => void;

interface MediaEntry {
	readonly name: string;
	readonly path: string;
}

/** The files in a pull request's media folder, each inside the repository. */
async function mediaEntries(rootDirectory: string, folder: string): Promise<MediaEntry[]> {
	const names = (await readdir(await repositoryFile(rootDirectory, folder))).filter((name) => !name.startsWith('.'));
	return Promise.all(
		names.map(async (name) => ({ name, path: await repositoryFile(rootDirectory, `${folder}/${name}`) })),
	);
}

/** The release note in `entries`, or null when there is none or it breaks the rules (with a warning). */
async function readNote(
	entries: readonly MediaEntry[],
	warnFor: (what: string, problems: readonly string[]) => void,
): Promise<ShippedPullRequest['note']> {
	const entry = entries.find(({ name }) => name === releaseNoteName);
	if (entry === undefined) {
		return null;
	}

	const source = await readFile(entry.path, 'utf8');
	const problems = releaseNoteProblems(source);
	warnFor(releaseNoteName, problems);
	return problems.length === 0 ? readReleaseNote(source) : null;
}

/** The pictures and clips in `entries`, or none when they break the rules (with a warning). */
async function readFiles(
	entries: readonly MediaEntry[],
	warnFor: (what: string, problems: readonly string[]) => void,
): Promise<ShippedPullRequest['files']> {
	const media = entries.filter(({ name }) => name !== releaseNoteName).toSorted((a, b) => a.name.localeCompare(b.name));
	const sizes = await Promise.all(media.map(async (file) => ({ name: file.name, size: (await stat(file.path)).size })));
	const problems = mediaProblems(sizes);
	warnFor('pictures', problems);
	return problems.length > 0
		? []
		: Promise.all(media.map(async (file) => ({ bytes: new Uint8Array(await readFile(file.path)), name: file.name })));
}

async function readFeature(
	rootDirectory: string,
	config: ShipConfig,
	number: number,
	warn: Warn,
): Promise<Pick<ShippedPullRequest, 'files' | 'note'>> {
	const folder = mediaDirectory(config.changelog.directory, number);
	if (!existsSync(path.join(rootDirectory, folder))) {
		return { files: [], note: null };
	}

	const warnFor = (what: string, problems: readonly string[]): void => {
		if (problems.length > 0) {
			warn(`Not posting #${number}'s ${what}: ${problems.join(' ')}`);
		}
	};
	try {
		const entries = await mediaEntries(rootDirectory, folder);
		return { files: await readFiles(entries, warnFor), note: await readNote(entries, warnFor) };
	} catch (error) {
		warnFor('media', [errorText(error)]);
		return { files: [], note: null };
	}
}

/** The pull requests in `since`, each with the media saved in this checkout. */
export async function readShipped(
	rootDirectory: string,
	config: ShipConfig,
	since: SinceLastDeploy,
	warn: Warn,
): Promise<{ readonly otherCommits: number; readonly pullRequests: readonly ShippedPullRequest[] }> {
	const { otherCommits, pullRequests } = sortCommitsSinceDeploy(since.commits);
	const shipped = await Promise.all(
		pullRequests.map(async ({ number, title }) => ({
			number,
			title,
			...(await readFeature(rootDirectory, config, number, warn)),
		})),
	);
	return { otherCommits: otherCommits.length, pullRequests: shipped };
}
