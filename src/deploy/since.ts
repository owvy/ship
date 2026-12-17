// What merged since an environment's last deploy, read from git.

import type { ShipConfig } from '../config/config.js';

import { type Git, gitSaysYes } from '../lib/git.js';
import { lines } from '../lib/text.js';
import { fetchDeployTags, latestDeployTag } from './tags.js';

/** A commit as `git log` lists it: short hash, `YYYY-MM-DD`, subject, and the rest of its message when it has one. */
export interface Commit {
	readonly body?: string;
	readonly date: string;
	readonly sha: string;
	readonly subject: string;
}

/** A pull request a squash merge or a merge commit brought in. */
export interface MergedPullRequest {
	readonly date: string;
	readonly number: number;
	readonly title: string;
}

/** What merged since an environment's last deploy. */
export interface SinceLastDeploy {
	/** First-parent commits since the deploy, newest first. */
	readonly commits: readonly Commit[];
	/** The deployed commit, or null when no deploy is recorded. */
	readonly deployed: Commit | null;
	/**
	 * The default branch's commit with exactly the deployed files, when the
	 * deploy was made before its pull request merged; null otherwise.
	 */
	readonly landed: Commit | null;
	/** False when neither the deployed commit nor its files are on the default branch. */
	readonly onMain: boolean;
	/** The deploy tag, or null when no deploy is recorded. */
	readonly tag: string | null;
	/** Files under the config's `warnWhenChanged` paths that were added, edited or deleted since. */
	readonly watchedChanges: readonly string[];
}

/** A squash merge's subject, or a merge commit's when GitHub titles it after the pull request: `Title (#123)`. */
const titledSubject = /^(?<title>.*) \(#(?<number>\d+)\)$/;

/** GitHub's default merge commit subject. The pull request's title is the first line of the body. */
const mergeSubject = /^Merge pull request #(?<number>\d+) from \S+$/;

/** The pull request `commit` merged, or null when it was pushed without one. */
function mergedPullRequest({ body = '', date, subject }: Commit): MergedPullRequest | null {
	const titled = titledSubject.exec(subject)?.groups;
	if (titled !== undefined) {
		return { date, number: Number(titled['number']), title: titled['title'] ?? '' };
	}

	const merge = mergeSubject.exec(subject)?.groups;
	if (merge === undefined) {
		return null;
	}

	const [title = ''] = body.split('\n', 1);
	return { date, number: Number(merge['number']), title: title === '' ? subject : title.trim() };
}

/**
 * Splits commits into the pull requests they merged and the commits pushed
 * without one, both keeping the order given.
 */
export function sortCommitsSinceDeploy(commits: readonly Commit[]): {
	readonly otherCommits: readonly Commit[];
	readonly pullRequests: readonly MergedPullRequest[];
} {
	const merged = commits.map((commit) => ({ commit, pullRequest: mergedPullRequest(commit) }));
	return {
		otherCommits: merged.filter(({ pullRequest }) => pullRequest === null).map(({ commit }) => commit),
		pullRequests: merged.flatMap(({ pullRequest }) => pullRequest ?? []),
	};
}

/** One line for a commit, then its body. `-z` ends each commit with a NUL, since a body has lines of its own. */
const commitFormat = ['-z', '--format=%h%x09%cd%x09%s%n%b', '--date=short'];

const parseCommits = (output: string): Commit[] =>
	output
		.split('\0')
		.filter((entry) => entry !== '')
		.map((entry) => {
			const [line = '', ...rest] = entry.split('\n');
			const [sha = '', date = '', ...subject] = line.split('\t');
			const body = rest.join('\n').trim();
			return { date, sha, subject: subject.join('\t'), ...(body !== '' && { body }) };
		});

/** The id of all the files of `commit` together: two commits with the same one have exactly the same files. */
export const treeOf = async (git: Git, commit: string): Promise<string> => git('log', '-1', '--format=%T', commit);

/**
 * The commit of `branch` that brought in `commit`'s files, when `commit`
 * isn't one of the branch's own: it was deployed before its pull request
 * merged, as a merge commit or as a new commit. It is found by its tree, so
 * only a commit with exactly the deployed files counts. The oldest wins:
 * files that came back later, as after a revert, never hide what came between.
 */
export async function landedCommit(git: Git, commit: string, branch: string): Promise<string | null> {
	const [sha = '', tree = ''] = (await git('log', '-1', '--format=%H %T', commit)).split(' ', 2);
	const newer = lines(await git('log', '--first-parent', '--format=%H %T %P', `${commit}..${branch}`)).map((line) => {
		const [newerSha = '', newerTree = '', firstParent = ''] = line.split(' ', 3);
		return { firstParent, sha: newerSha, tree: newerTree };
	});
	// The branch continues from the deployed commit itself.
	return newer.at(-1)?.firstParent === sha ? null : (newer.findLast((each) => each.tree === tree)?.sha ?? null);
}

/**
 * What `site`'s next deploy ships up to `head`, after fetching the default
 * branch and that site's deploy tags. With `before` (a deploy tag), the last
 * deploy is the one before it, to read a past deploy again.
 */
export async function readSinceLastDeploy(
	git: Git,
	config: ShipConfig,
	options: { readonly before?: string; readonly head: string; readonly site: string },
): Promise<SinceLastDeploy> {
	const { before, head, site } = options;
	const tags = await fetchDeployTags(git, site, config.defaultBranch);
	const tag = latestDeployTag(
		tags.filter((each) => before === undefined || each < before),
		site,
	);
	if (tag === null) {
		return { commits: [], deployed: null, landed: null, onMain: true, tag, watchedChanges: [] };
	}

	const landedSha = await landedCommit(git, tag, head);
	const range = `${landedSha ?? tag}..${head}`;
	const [deployed = null] = parseCommits(await git('log', '-1', ...commitFormat, `${tag}^0`));
	const [landed = null] = landedSha === null ? [] : parseCommits(await git('log', '-1', ...commitFormat, landedSha));
	return {
		commits: parseCommits(await git('log', '--first-parent', ...commitFormat, range)),
		deployed,
		landed,
		onMain: landed !== null || (await gitSaysYes(git, 'merge-base', '--is-ancestor', tag, head)),
		tag,
		// With no paths, `git diff -- ` would list every changed file.
		watchedChanges:
			config.warnWhenChanged.length === 0
				? []
				: lines(await git('diff', '--name-only', range, '--', ...config.warnWhenChanged)),
	};
}
