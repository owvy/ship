import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from '../cli/context.js';
import type { ShipConfig } from '../config/config.js';
import type { Git } from '../lib/git.js';

import { parseArguments, revision } from '../cli/arguments.js';
import { CommandError } from '../lib/errors.js';
import { repositoryFile } from '../lib/files.js';
import { errorText, lines } from '../lib/text.js';
import {
	foreignFragmentChanges,
	fragmentPath,
	isPullNumber,
	maxFragmentBullets,
	validateChangelogFragment,
} from './fragments.js';
import { mediaDirectory, mediaProblems, releaseNoteName, releaseNoteProblems } from './media.js';

/**
 * The files under `<changelog>/pending/` a pull request changes. With
 * `head`, between the two commits (CI). Without it, everything since the
 * branch left `base`, uncommitted and new files included, so a local check
 * sees what CI will. Renames count as a deletion and an addition.
 */
async function changedPendingFiles(
	git: Git,
	options: { readonly base: string; readonly directory: string; readonly head: string | undefined },
): Promise<string[]> {
	const pending = `${options.directory}/pending/`;
	if (options.head !== undefined) {
		return lines(await git('diff', '--name-only', '--no-renames', `${options.base}...${options.head}`, '--', pending));
	}

	const forkPoint = await git('merge-base', options.base, 'HEAD');
	const changed = lines(await git('diff', '--name-only', '--no-renames', forkPoint, '--', pending));
	const added = lines(await git('ls-files', '--others', '--exclude-standard', '--', pending));
	return [...new Set([...changed, ...added])].toSorted((a, b) => a.localeCompare(b));
}

/** The real path of `relative` inside the repository, or null when a link takes it outside. */
async function inside(rootDirectory: string, relative: string): Promise<string | null> {
	try {
		return await repositoryFile(rootDirectory, relative);
	} catch {
		return null;
	}
}

/** Why a pull request's media folder can't be posted; empty when it can (or there is none). */
async function mediaFolderProblems(context: Context, config: ShipConfig, pullNumber: string): Promise<string[]> {
	const folder = mediaDirectory(config.changelog.directory, pullNumber);
	if (!existsSync(path.join(context.rootDirectory, folder))) {
		return [];
	}

	const directory = await inside(context.rootDirectory, folder);
	if (directory === null) {
		return [`${folder} is a link to something outside the repository; commit the files themselves.`];
	}

	const names = (await readdir(directory)).filter((name) => !name.startsWith('.'));
	const files = await Promise.all(
		names.map(async (name) => ({ name, path: await inside(context.rootDirectory, `${folder}/${name}`) })),
	);
	const linked = files
		.filter((file) => file.path === null)
		.map(({ name }) => `${name} is a link to something outside the repository; commit the file itself.`);
	const real = files.flatMap(({ name, path: file }) => (file === null ? [] : { name, path: file }));
	const media = await Promise.all(
		real
			.filter(({ name }) => name !== releaseNoteName)
			.map(async (file) => ({ name: file.name, size: (await stat(file.path)).size })),
	);
	const note = real.find(({ name }) => name === releaseNoteName);
	const noteProblems =
		note === undefined
			? []
			: releaseNoteProblems(await readFile(note.path, 'utf8')).map((problem) => `${releaseNoteName}: ${problem}`);
	return [...linked, ...mediaProblems(media), ...noteProblems];
}

/** The fragment's text, or a CommandError saying it is missing. */
async function readFragment(context: Context, fragment: string): Promise<string> {
	try {
		return await readFile(await repositoryFile(context.rootDirectory, fragment), 'utf8');
	} catch (error) {
		throw new CommandError(
			existsSync(path.join(context.rootDirectory, fragment))
				? errorText(error)
				: `Missing ${fragment}. Add one to this pull request with one to ${maxFragmentBullets} short "- " bullets.`,
		);
	}
}

/** What to try when `base` was the default and the comparison looks wrong. */
const fetchHint = (givenBase: string | undefined, base: string): string =>
	givenBase === undefined ? ` If ${base} is out of date, run git fetch first.` : '';

/** `changedPendingFiles`, or a CommandError saying the comparison failed. */
async function comparePending(
	context: Context,
	options: { readonly base: string; readonly directory: string; readonly head: string | undefined },
	hint: string,
): Promise<string[]> {
	try {
		return await changedPendingFiles(context.git, options);
	} catch (error) {
		throw new CommandError(`Couldn't compare with ${options.base}.${hint}\n${errorText(error)}`);
	}
}

/** A list of problems as one message, under `title`. */
const problemList = (title: string, problems: readonly string[]): string =>
	[title, ...problems.map((problem) => `- ${problem}`)].join('\n');

/**
 * `changelog check <pr> [base] [head]`: the pull request's fragment is valid,
 * it changes no other fragment since `base` (default origin/<main>), and its
 * media can be posted.
 */
export async function checkChangelog(context: Context, commandArguments: readonly string[]): Promise<void> {
	const [pullNumber, givenBase, head] = parseArguments(commandArguments).positional;
	if (!isPullNumber(pullNumber)) {
		throw new CommandError('Usage: owvy-ship changelog check <pr-number> [base] [head]');
	}

	const config = await context.loadConfig();
	const { directory } = config.changelog;
	const base = revision(givenBase ?? `origin/${config.defaultBranch}`, 'The base');
	if (head !== undefined) {
		revision(head, 'The head');
	}

	const fragment = fragmentPath(directory, pullNumber);
	const errors = validateChangelogFragment(await readFragment(context, fragment), maxFragmentBullets);
	if (errors.length > 0) {
		throw new CommandError(problemList(`${fragment} is invalid:`, errors));
	}

	const hint = fetchHint(givenBase, base);
	const changed = await comparePending(context, { base, directory, head }, hint);
	const foreign = foreignFragmentChanges(directory, pullNumber, changed);
	if (foreign.length > 0) {
		const title = `Only ${fragment} may change under ${directory}/pending/. Undo the change to:`;
		throw new CommandError([problemList(title, foreign), hint.trim()].filter((part) => part !== '').join('\n'));
	}

	const problems = await mediaFolderProblems(context, config, pullNumber);
	if (problems.length > 0) {
		throw new CommandError(problemList(`${mediaDirectory(directory, pullNumber)}/ can't be posted:`, problems));
	}

	context.print(`${fragment} is valid.`);
}
