// The parts that touch git, the file system, GitHub and secrets.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import type { PullRequest } from './changelog.js';
import type { ShippedPullRequest } from './release-post.js';

import { errorText, type ShipConfig } from './config.js';
import {
	type Commit,
	deployTagPrefix,
	latestDeployTag,
	type SinceLastDeploy,
	sortCommitsSinceDeploy,
} from './deploy-tags.js';
import { request } from './http.js';
import { mediaDirectory, mediaProblems, readReleaseNote, releaseNoteName, releaseNoteProblems } from './media.js';

const run = promisify(execFile);

/**
 * The real path of `relative` under `rootDirectory`. Refused when a
 * symbolic link takes it outside the repository: a pull request could
 * commit `changelog/media/12/shot.png` as a link to `~/.ssh/id_ed25519`,
 * and the deploy would post that file to Slack.
 */
export async function repositoryFile(rootDirectory: string, relative: string): Promise<string> {
	const root = await realpath(rootDirectory);
	const file = await realpath(path.join(rootDirectory, relative));
	if (!file.startsWith(`${root}${path.sep}`)) {
		throw new Error(`${relative} is a link to something outside the repository; commit the file itself.`);
	}

	return file;
}

/** Runs git in a repository and resolves to its trimmed output. */
export type Git = (...gitArguments: string[]) => Promise<string>;

/** A `Git` for the repository at `rootDirectory`. */
export function createGit(rootDirectory: string): Git {
	return async (...gitArguments) => {
		const { stdout } = await run('git', gitArguments, { cwd: rootDirectory, maxBuffer: 16 * 1024 * 1024 });
		return stdout.trim();
	};
}

const lines = (output: string): string[] => (output === '' ? [] : output.split('\n'));

const commitFormat = '--format=%h%x09%cd%x09%s';

function parseCommits(output: string): Commit[] {
	return lines(output).map((line) => {
		const [sha = '', date = '', ...subject] = line.split('\t');
		return { date, sha, subject: subject.join('\t') };
	});
}

/**
 * The files under `<changelog>/pending/` a pull request changes. With
 * `head`, between the two commits (CI). Without it, everything since the
 * branch left `base`, uncommitted and new files included, so a local check
 * sees what CI will. Renames count as a deletion and an addition.
 */
export async function changedPendingFiles(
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

/**
 * What `site`'s next deploy ships up to `head`, after fetching the main
 * branch and that site's deploy tags. With `before` (a deploy tag), the last
 * deploy is the one before it, to read a past deploy again.
 */
export async function readSinceLastDeploy(
	git: Git,
	config: ShipConfig,
	options: { readonly before?: string; readonly head: string; readonly site: string },
): Promise<SinceLastDeploy> {
	const prefix = deployTagPrefix(options.site);
	await git('fetch', '--quiet', 'origin', config.defaultBranch, `+refs/tags/${prefix}*:refs/tags/${prefix}*`);
	const { before } = options;
	const tags = lines(await git('tag', '--list', `${prefix}*`)).filter((tag) => before === undefined || tag < before);
	const tag = latestDeployTag(tags, options.site);
	if (tag === null) {
		return { commits: [], deployed: null, onMain: true, tag, watchedChanges: [] };
	}

	const [deployed = null] = parseCommits(await git('log', '-1', commitFormat, '--date=short', `${tag}^0`));
	const range = `${tag}..${options.head}`;
	const commits = parseCommits(await git('log', '--first-parent', commitFormat, '--date=short', range));
	// With no paths, `git diff -- ` would list every changed file.
	const watchedChanges =
		config.warnWhenChanged.length === 0
			? []
			: lines(await git('diff', '--name-only', range, '--', ...config.warnWhenChanged));

	const onMain = await isAncestor(git, tag, options.head);
	return { commits, deployed, onMain, tag, watchedChanges };
}

async function isAncestor(git: Git, commit: string, head: string): Promise<boolean> {
	try {
		await git('merge-base', '--is-ancestor', commit, head);
		return true;
	} catch {
		return false;
	}
}

/** Warnings collected while reading release media; the post goes on without the bad parts. */
export type Warn = (message: string) => void;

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

	let entries: { name: string; path: string }[];
	try {
		const names = (await readdir(await repositoryFile(rootDirectory, folder))).filter((name) => !name.startsWith('.'));
		entries = await Promise.all(
			names.map(async (name) => ({ name, path: await repositoryFile(rootDirectory, `${folder}/${name}`) })),
		);
	} catch (error) {
		warn(`Not posting #${number}'s media: ${errorText(error)}`);
		return { files: [], note: null };
	}

	let note = null;
	const releaseNote = entries.find(({ name }) => name === releaseNoteName);
	if (releaseNote !== undefined) {
		const source = await readFile(releaseNote.path, 'utf8');
		const problems = releaseNoteProblems(source, config.releaseNote);
		if (problems.length > 0) {
			warn(`Not posting #${number}'s ${releaseNoteName}: ${problems.join(' ')}`);
		} else {
			note = readReleaseNote(source);
		}
	}

	const media = entries.filter(({ name }) => name !== releaseNoteName).toSorted((a, b) => a.name.localeCompare(b.name));
	const sizes = await Promise.all(media.map(async (file) => ({ name: file.name, size: (await stat(file.path)).size })));
	const problems = mediaProblems(sizes, config.media);
	if (problems.length > 0) {
		warn(`Not posting #${number}'s pictures: ${problems.join(' ')}`);
		return { files: [], note };
	}

	const files = await Promise.all(
		media.map(async (file) => ({ bytes: new Uint8Array(await readFile(file.path)), name: file.name })),
	);
	return { files, note };
}

/** The pull requests in `since`, each with the media saved in this checkout. */
export async function readShipped(
	rootDirectory: string,
	config: ShipConfig,
	since: SinceLastDeploy,
	warn: Warn,
): Promise<{ otherCommits: number; pullRequests: ShippedPullRequest[] }> {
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

/** A token for GitHub's API: GITHUB_TOKEN, else the GitHub CLI's login, else none. */
export async function githubToken(): Promise<string | undefined> {
	const token = process.env['GITHUB_TOKEN'];
	if (token !== undefined && token !== '') {
		return token;
	}

	try {
		return (await run('gh', ['auth', 'token'])).stdout.trim();
	} catch {
		return undefined;
	}
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null;

/** A pull request's title and merge state from GitHub. */
export async function fetchPull(
	repository: string,
	number: number,
	options: { readonly fetch?: typeof fetch; readonly token: string | undefined },
): Promise<PullRequest> {
	const send = options.fetch ?? fetch;
	const headers: Record<string, string> = {
		accept: 'application/vnd.github+json',
		'x-github-api-version': '2022-11-28',
	};
	if (options.token !== undefined) {
		headers['authorization'] = `Bearer ${options.token}`;
	}

	const response = await request(
		send,
		`https://api.github.com/repos/${repository}/pulls/${number}`,
		{ headers },
		{ idempotent: true },
	);
	if (!response.ok) {
		throw new Error(`GitHub returned ${response.status} while reading #${number}.`);
	}

	const pull: unknown = await response.json();
	if (!isRecord(pull) || typeof pull['title'] !== 'string' || typeof pull['merged'] !== 'boolean') {
		throw new TypeError(`GitHub returned unexpected data for #${number}.`);
	}

	const mergedAt = pull['merged_at'];
	return { merged: pull['merged'], mergedAt: typeof mergedAt === 'string' ? mergedAt : null, title: pull['title'] };
}

/**
 * A secret by reference: `op://vault/item/field` through the 1Password CLI,
 * `env:NAME` from the environment, or `cmd:<command>`, what a shell command
 * prints (any secret manager's CLI). Never printed or written.
 */
/**
 * In GitHub Actions, tells the runner to hide `value` in every later log line
 * (`::add-mask::`), so a command that prints a secret by mistake shows `***`.
 * Elsewhere, output goes to your own terminal and nothing is done.
 */
export function maskSecret(value: string): void {
	if (process.env['GITHUB_ACTIONS'] !== 'true') {
		return;
	}

	for (const line of value.split(/\r?\n/u)) {
		if (line.trim() !== '') {
			process.stdout.write(`::add-mask::${line}\n`);
		}
	}
}

export async function readSecret(reference: string): Promise<string> {
	const value = await readSecretValue(reference);
	maskSecret(value);
	return value;
}

async function readSecretValue(reference: string): Promise<string> {
	if (reference.startsWith('env:')) {
		const name = reference.slice(4);
		const value = process.env[name];
		if (value === undefined || value === '') {
			throw new Error(`${name} is not set.`);
		}

		return value;
	}

	if (reference.startsWith('cmd:')) {
		try {
			const { stdout } = await run('sh', ['-c', reference.slice(4)]);
			return stdout.trim();
		} catch (error) {
			throw new Error(`Could not read a secret with \`${reference.slice(4)}\`: ${errorText(error)}`, { cause: error });
		}
	}

	try {
		const { stdout } = await run('op', ['read', reference]);
		return stdout.trim();
	} catch (error) {
		throw new Error(`Could not read ${reference} from 1Password: ${errorText(error)}`, { cause: error });
	}
}
