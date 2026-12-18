// The pull request that takes rolled-back changes out of the default branch.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Context } from '../cli/context.js';
import type { Environment, ShipConfig } from '../config/config.js';

import { CommandError } from '../lib/errors.js';
import { createGit, type Git, gitSaysYes } from '../lib/git.js';
import { githubToken, postToGitHub } from '../lib/github.js';
import { isRecord, nonEmpty } from '../lib/json.js';
import { errorText, lines } from '../lib/text.js';
import { type Commit, sortCommitsSinceDeploy } from './since.js';

/** A rollback whose changes also leave the default branch. */
export interface RolledBack {
	/** The commits that went offline, newest first. */
	readonly gone: readonly Commit[];
	/** The commit that was live before, full. */
	readonly live: string;
	/** The environment's key, which names the branch. */
	readonly key: string;
	readonly site: Environment;
	/** The commit that is live again, full. */
	readonly target: string;
	/** Files under `warnWhenChanged` among the changes. */
	readonly watched: readonly string[];
}

/** Stops, before a rollback starts, when there is nothing on the default branch to take out. */
export async function requireRevertable(
	git: Git,
	{ defaultBranch }: ShipConfig,
	{ gone, live }: Pick<RolledBack, 'gone' | 'live'>,
): Promise<void> {
	if (gone.length === 0) {
		throw new CommandError('Nothing goes offline, so there is nothing to revert. Run it without --open-revert.');
	}

	await git('fetch', '--quiet', 'origin', defaultBranch);
	if (!(await gitSaysYes(git, 'merge-base', '--is-ancestor', live, `origin/${defaultBranch}`))) {
		throw new CommandError(
			`What is live isn't on ${defaultBranch}, so there is nothing to revert there. Run it without --open-revert.`,
		);
	}
}

/** The commit's message and the pull request's text. */
function describeRevert(
	{ defaultBranch }: ShipConfig,
	{ gone, live, site, target, watched }: RolledBack,
): { readonly body: string; readonly title: string } {
	const { otherCommits, pullRequests } = sortCommitsSinceDeploy(gone);
	const changes = [
		...pullRequests.map(({ number, title }) => `${title} (#${number})`),
		...otherCommits.map(({ sha, subject }) => `${subject} (${sha})`),
	];
	const [only = ''] = changes;
	return {
		body: [
			`${site.name} was rolled back from ${live.slice(0, 7)} to ${target.slice(0, 7)}. This takes the same changes out of ${defaultBranch}, so the next deploy doesn't bring them back:`,
			'',
			...changes.map((change) => `- ${change}`),
			...(watched.length === 0
				? []
				: [
						'',
						'**Check these files before merging.** Reverting a file does not undo what it did. If one is a database migration that already ran, keep it: put it back on this branch.',
						'',
						...watched.map((file) => `- \`${file}\``),
					]),
			'',
			'To bring the changes back later, revert this pull request.',
		].join('\n'),
		title: changes.length === 1 ? `revert: ${only}` : `revert: ${changes.length} changes rolled back from ${site.name}`,
	};
}

/**
 * A commit on top of the default branch without what came between `target`
 * and `live`; later commits stay, and so does the changelog, which says what
 * merged. Null when the default branch lacks those changes already. It works
 * in a temporary worktree, so the checkout isn't touched.
 */
async function revertCommit(
	git: Git,
	config: ShipConfig,
	options: { readonly live: string; readonly message: readonly string[]; readonly target: string },
): Promise<string | null> {
	const { live, message, target } = options;
	const changelog = config.changelog.directory;
	const parent = await mkdtemp(path.join(tmpdir(), 'owvy-ship-revert-'));
	const directory = path.join(parent, 'worktree');
	try {
		await git('worktree', 'add', '--quiet', '--no-checkout', '--detach', directory, live);
		const there = createGit(directory);
		// The files of `target`, with the changelog of `live`.
		await there('read-tree', target);
		await there('rm', '-r', '--quiet', '--cached', '--ignore-unmatch', '--', changelog);
		if (await gitSaysYes(there, 'cat-file', '-e', `${live}:${changelog}`)) {
			await there('read-tree', `--prefix=${changelog}/`, `${live}:${changelog}`);
		}

		const undone = await there(
			'commit-tree',
			await there('write-tree'),
			'-p',
			live,
			...message.flatMap((paragraph) => ['-m', paragraph]),
		);
		await there('checkout', '--quiet', '--force', '--detach', `origin/${config.defaultBranch}`);
		// The app's own commit hooks have no node_modules here, and nothing to check.
		if (await gitSaysYes(there, '-c', 'core.hooksPath=/dev/null', 'cherry-pick', undone)) {
			return await there('rev-parse', 'HEAD');
		}

		const conflicts = lines(await there('diff', '--name-only', '--diff-filter=U'));
		if (conflicts.length === 0) {
			if (await gitSaysYes(there, 'diff', '--cached', '--quiet')) {
				return null;
			}

			throw new Error('git could not commit the revert, such as when signing it fails.');
		}

		throw new Error(`later commits changed the same lines in ${conflicts.join(', ')}. Revert it by hand.`);
	} finally {
		// When adding it failed, there is none to remove.
		await gitSaysYes(git, 'worktree', 'remove', '--force', directory);
		await rm(parent, { force: true, recursive: true });
	}
}

/** Opens the pull request for `branch` and resolves to its address. */
async function openPullRequest(
	context: Context,
	config: ShipConfig,
	pull: { readonly body: string; readonly branch: string; readonly title: string },
): Promise<string> {
	const token = nonEmpty(await githubToken(context.plugins.env));
	if (token === undefined) {
		throw new Error('no GitHub token: set GITHUB_TOKEN or sign in with `gh auth login`.');
	}

	const answer = await postToGitHub(
		`repos/${config.repository}/pulls`,
		{ base: config.defaultBranch, body: pull.body, head: pull.branch, title: pull.title },
		{ fetch: context.plugins.fetch, token },
	);
	return (
		(isRecord(answer) ? nonEmpty(answer['html_url']) : undefined) ?? `https://github.com/${config.repository}/pulls`
	);
}

/**
 * Opens a pull request that takes what a rollback took offline out of the
 * default branch too. It never pushes to the default branch itself. The
 * rollback is done by now, so whatever goes wrong here is only a warning.
 */
export async function openRevert(context: Context, config: ShipConfig, rolledBack: RolledBack): Promise<void> {
	const { key, live, target } = rolledBack;
	const { defaultBranch, repository } = config;
	const { body, title } = describeRevert(config, rolledBack);
	try {
		const commit = await context.waitFor(`Reverting it on a branch from ${defaultBranch}`, async () =>
			revertCommit(context.git, config, { live, message: [title, body], target }),
		);
		if (commit === null) {
			context.print(`${defaultBranch} doesn't have what went offline any more, so there is nothing to revert.`);
			return;
		}

		const time = context.now().toISOString().slice(0, 19).replaceAll(/[:T]/g, '-');
		const branch = `revert/${key}-${time}`;
		await context.git('push', '--quiet', 'origin', `${commit}:refs/heads/${branch}`);
		try {
			context.print(
				`Opened ${await openPullRequest(context, config, { body, branch, title })} to revert it on ${defaultBranch}.`,
			);
		} catch (error) {
			context.error(
				`!! The revert is on the branch ${branch}, but its pull request wasn't opened: ${errorText(error)}\nOpen it here: https://github.com/${repository}/compare/${defaultBranch}...${branch}?expand=1`,
			);
		}
	} catch (error) {
		context.error(
			`!! No revert was opened: ${errorText(error).trim()}\n${defaultBranch} still has what went offline, so the next deploy brings it back.`,
		);
	}
}
