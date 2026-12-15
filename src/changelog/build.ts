import { existsSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from '../cli/context.js';

import { parseArguments } from '../cli/arguments.js';
import { repositoryUrl } from '../config/config.js';
import { CommandError } from '../lib/errors.js';
import { repositoryFile } from '../lib/files.js';
import { fetchPull, githubToken, type PullRequest } from '../lib/github.js';
import { buildHistory, fragmentPath, historyPath, isPullNumber, pendingPullNumbers } from './fragments.js';

/** Reads a pull request's title and merge state; tests pass their own. */
export type ReadPull = (repository: string, number: number) => Promise<PullRequest>;

function parseBuildArguments(commandArguments: readonly string[]): {
	readonly dryRun: boolean;
	readonly requested: readonly number[];
} {
	const { flags, positional } = parseArguments(commandArguments, { switches: ['--dry-run'] });
	if (positional.some((argument) => !isPullNumber(argument))) {
		throw new CommandError('Usage: owvy-ship changelog build [--dry-run] [<pr-number>...]');
	}

	return { dryRun: flags.has('--dry-run'), requested: positional.map(Number) };
}

/** GitHub, with GITHUB_TOKEN or the GitHub CLI's sign-in when there is one. */
const readFromGitHub = (context: Context): ReadPull => {
	const token = githubToken(context.plugins.env);
	return async (repository, number) =>
		fetchPull(repository, number, { fetch: context.plugins.fetch, token: await token });
};

/**
 * `changelog build [--dry-run] [<pr>...]`: writes merged pull requests'
 * fragments into HISTORY.md, oldest merge first, and deletes them. Titles
 * and merge times come from GitHub.
 */
export async function buildChangelog(
	context: Context,
	commandArguments: readonly string[],
	readPull: ReadPull = readFromGitHub(context),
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

	const read = await Promise.all(
		numbers.map(async (number) => ({
			fragment: await readFile(await repositoryFile(context.rootDirectory, fragmentPath(directory, number)), 'utf8'),
			number,
			pull: await readPull(config.repository, number),
		})),
	);
	const history = path.join(context.rootDirectory, historyPath(directory));
	const result = buildHistory(await readFile(history, 'utf8'), {
		fragments: new Map(read.map(({ fragment, number }) => [number, fragment])),
		pullUrl: (number) => `${repositoryUrl(config)}/pull/${number}`,
		pulls: new Map(read.map(({ number, pull }) => [number, pull])),
	});
	const report = [
		...result.skipped.map(({ number, reason }) => `Skipped #${number}: ${reason}.`),
		...result.added.map(({ alreadyRecorded, number }) =>
			alreadyRecorded ? `#${number} was already in HISTORY.md; removing its fragment.` : `Recorded #${number}.`,
		),
		...(dryRun ? ['Dry run: no files changed.'] : []),
	];
	for (const line of report) {
		context.print(line);
	}

	if (!dryRun) {
		await writeFile(history, result.history);
		await Promise.all(
			result.added.map(async ({ number }) => rm(path.join(context.rootDirectory, fragmentPath(directory, number)))),
		);
	}

	if (result.failed.length > 0) {
		throw new CommandError(
			result.failed.map(({ message, number }) => `Could not add #${number}: ${message}`).join('\n'),
		);
	}
}
