import { existsSync } from 'node:fs';
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
	buildHistory,
	foreignFragmentChanges,
	fragmentPath,
	historyPath,
	pendingPullNumbers,
	type PullRequest,
	validateChangelogFragment,
} from '../changelog.js';
import { errorText, type ShipConfig } from '../config.js';
import { changedPendingFiles, fetchPull, githubToken, repositoryFile } from '../io.js';
import { mediaDirectory, mediaProblems, releaseNoteName, releaseNoteProblems } from '../media.js';
import { revision } from './arguments.js';
import { CommandError, type Context, repositoryUrl } from './context.js';

const isPullNumber = (value: string | undefined): value is string => value !== undefined && /^\d+$/.test(value);

async function mediaFolderProblems(context: Context, config: ShipConfig, pullNumber: string): Promise<string[]> {
	const folder = mediaDirectory(config.changelog.directory, pullNumber);
	if (!existsSync(path.join(context.rootDirectory, folder))) {
		return [];
	}

	const inside = async (relative: string): Promise<string | null> => {
		try {
			return await repositoryFile(context.rootDirectory, relative);
		} catch {
			return null;
		}
	};
	const directory = await inside(folder);
	if (directory === null) {
		return [`${folder} is a link to something outside the repository; commit the files themselves.`];
	}

	const names = (await readdir(directory)).filter((name) => !name.startsWith('.'));
	const problems: string[] = [];
	const files: { name: string; path: string }[] = [];
	for (const name of names) {
		const file = await inside(`${folder}/${name}`);
		if (file === null) {
			problems.push(`${name} is a link to something outside the repository; commit the file itself.`);
		} else {
			files.push({ name, path: file });
		}
	}

	const media = await Promise.all(
		files
			.filter(({ name }) => name !== releaseNoteName)
			.map(async (file) => ({ name: file.name, size: (await stat(file.path)).size })),
	);
	problems.push(...mediaProblems(media, config.media));
	const note = files.find(({ name }) => name === releaseNoteName);
	if (note !== undefined) {
		const source = await readFile(note.path, 'utf8');
		problems.push(
			...releaseNoteProblems(source, config.releaseNote).map((problem) => `${releaseNoteName}: ${problem}`),
		);
	}

	return problems;
}

/**
 * `changelog check <pr> [base] [head]`: the pull request's fragment is valid,
 * it changes no other fragment since `base` (default origin/<main>), and its
 * media can be posted.
 */
export async function checkChangelog(context: Context, commandArguments: readonly string[]): Promise<void> {
	const [pullNumber, givenBase, head] = commandArguments;
	if (!isPullNumber(pullNumber)) {
		throw new CommandError('Usage: owvy-ship changelog check <pr-number> [base] [head]');
	}

	const config = await context.loadConfig();
	const { directory } = config.changelog;
	const base = revision(givenBase ?? `origin/${config.defaultBranch}`, 'The base');
	if (head !== undefined) {
		revision(head, 'The head');
	}

	const fetchHint = givenBase === undefined ? ` If ${base} is out of date, run git fetch first.` : '';
	const fragment = fragmentPath(directory, pullNumber);
	let source: string;
	try {
		source = await readFile(await repositoryFile(context.rootDirectory, fragment), 'utf8');
	} catch (error) {
		if (existsSync(path.join(context.rootDirectory, fragment))) {
			throw new CommandError(errorText(error));
		}

		throw new CommandError(
			`Missing ${fragment}. Add one to this pull request with one to ${config.changelog.maxBullets} short "- " bullets.`,
		);
	}

	const errors = validateChangelogFragment(source, config.changelog.maxBullets);
	if (errors.length > 0) {
		throw new CommandError([`${fragment} is invalid:`, ...errors.map((error) => `- ${error}`)].join('\n'));
	}

	let changed: string[];
	try {
		changed = await changedPendingFiles(context.git, { base, directory, head });
	} catch (error) {
		throw new CommandError(`Couldn't compare with ${base}.${fetchHint}\n${errorText(error)}`);
	}

	const foreign = foreignFragmentChanges(directory, pullNumber, changed);
	if (foreign.length > 0) {
		throw new CommandError(
			[
				`Only ${fragment} may change under ${directory}/pending/. Undo the change to:`,
				...foreign.map((file) => `- ${file}`),
				fetchHint.trim(),
			].join('\n'),
		);
	}

	const problems = await mediaFolderProblems(context, config, pullNumber);
	if (problems.length > 0) {
		throw new CommandError(
			[`${mediaDirectory(directory, pullNumber)}/ can't be posted:`, ...problems.map((problem) => `- ${problem}`)].join(
				'\n',
			),
		);
	}

	context.print(`${fragment} is valid.`);
}

function parseBuildArguments(commandArguments: readonly string[]): { dryRun: boolean; requested: number[] } {
	const unknown = commandArguments.filter((argument) => argument !== '--dry-run' && !isPullNumber(argument));
	if (unknown.length > 0) {
		throw new CommandError('Usage: owvy-ship changelog build [--dry-run] [<pr-number>...]');
	}

	return {
		dryRun: commandArguments.includes('--dry-run'),
		requested: commandArguments.filter((argument) => isPullNumber(argument)).map(Number),
	};
}

/**
 * `changelog build [--dry-run] [<pr>...]`: writes merged pull requests'
 * fragments into HISTORY.md, oldest merge first, and deletes them. Titles
 * and merge times come from GitHub.
 */
export async function buildChangelog(
	context: Context,
	commandArguments: readonly string[],
	readPull: (repository: string, number: number, token: string | undefined) => Promise<PullRequest> = async (
		repository,
		number,
		token,
	) => fetchPull(repository, number, { token }),
): Promise<void> {
	const { dryRun, requested } = parseBuildArguments(commandArguments);
	const config = await context.loadConfig();
	const { directory } = config.changelog;
	const pendingDirectory = path.join(context.rootDirectory, directory, 'pending');
	const available = existsSync(pendingDirectory) ? pendingPullNumbers(await readdir(pendingDirectory)) : [];
	const numbers = requested.length > 0 ? requested : available;
	const missing = numbers.filter((number) => !available.includes(number));
	if (missing.length > 0) {
		throw new CommandError(`No fragment in ${directory}/pending/ for #${missing.join(', #')}.`);
	}

	if (numbers.length === 0) {
		context.print('No pending changelog fragments.');
		return;
	}

	const token = await githubToken();
	const fragments = new Map<number, string>();
	const pulls = new Map<number, PullRequest>();
	for (const number of numbers) {
		const file = await repositoryFile(context.rootDirectory, fragmentPath(directory, number));
		fragments.set(number, await readFile(file, 'utf8'));
		pulls.set(number, await readPull(config.repository, number, token));
	}

	const history = path.join(context.rootDirectory, historyPath(directory));
	const result = buildHistory(await readFile(history, 'utf8'), {
		fragments,
		pullUrl: (number) => `${repositoryUrl(config)}/pull/${number}`,
		pulls,
	});
	for (const { number, reason } of result.skipped) {
		context.print(`Skipped #${number}: ${reason}.`);
	}

	for (const { alreadyRecorded, number } of result.added) {
		context.print(
			alreadyRecorded ? `#${number} was already in HISTORY.md; removing its fragment.` : `Recorded #${number}.`,
		);
	}

	if (dryRun) {
		context.print('Dry run: no files changed.');
	} else {
		await writeFile(history, result.history);
		for (const { number } of result.added) {
			await rm(path.join(context.rootDirectory, fragmentPath(directory, number)));
		}
	}

	if (result.failed.length > 0) {
		throw new CommandError(
			result.failed.map(({ message, number }) => `Could not add #${number}: ${message}`).join('\n'),
		);
	}
}
