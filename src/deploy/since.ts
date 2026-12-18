// What merged since an environment's last deploy, read from git.

import type { ShipConfig } from '../config/config.js';

import { type Git, gitSaysYes } from '../lib/git.js';
import { lines } from '../lib/text.js';
import { fetchDeployTags, latestDeployTag } from './tags.js';

/** A commit as `git log` lists it: short hash, `YYYY-MM-DD`, subject. */
export interface Commit {
	readonly date: string;
	readonly sha: string;
	readonly subject: string;
}

/** A pull request a squash merge brought in (its subject ends in `(#123)`). */
export interface MergedPullRequest {
	readonly date: string;
	readonly number: number;
	/** The squash merge commit. */
	readonly sha: string;
	readonly title: string;
}

/** What merged since an environment's last deploy. */
export interface SinceLastDeploy {
	/** First-parent commits since the deploy, newest first. */
	readonly commits: readonly Commit[];
	/** The deployed commit, or null when no deploy is recorded. */
	readonly deployed: Commit | null;
	/** False when the deployed commit is no longer on the main branch. */
	readonly onMain: boolean;
	/** The deploy tag, or null when no deploy is recorded. */
	readonly tag: string | null;
	/** Files under the config's `warnWhenChanged` paths that were added, edited or deleted since. */
	readonly watchedChanges: readonly string[];
}

const pullRequestSubject = /^(?<title>.*) \(#(?<number>\d+)\)$/;

/**
 * Splits commits into the pull requests they merged and the commits pushed
 * without one, both keeping the order given.
 */
export function sortCommitsSinceDeploy(commits: readonly Commit[]): {
	readonly otherCommits: readonly Commit[];
	readonly pullRequests: readonly MergedPullRequest[];
} {
	const merged = commits.map((commit) => ({ commit, groups: pullRequestSubject.exec(commit.subject)?.groups }));
	return {
		otherCommits: merged.filter(({ groups }) => groups === undefined).map(({ commit }) => commit),
		pullRequests: merged.flatMap(({ commit, groups }) =>
			groups === undefined
				? []
				: {
						date: commit.date,
						number: Number(groups['number']),
						sha: commit.sha,
						title: groups['title'] ?? '',
					},
		),
	};
}

const commitFormat = '--format=%h%x09%cd%x09%s';

const parseCommits = (output: string): Commit[] =>
	lines(output).map((line) => {
		const [sha = '', date = '', ...subject] = line.split('\t');
		return { date, sha, subject: subject.join('\t') };
	});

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
		return { commits: [], deployed: null, onMain: true, tag, watchedChanges: [] };
	}

	const range = `${tag}..${head}`;
	const [deployed = null] = parseCommits(await git('log', '-1', commitFormat, '--date=short', `${tag}^0`));
	return {
		commits: parseCommits(await git('log', '--first-parent', commitFormat, '--date=short', range)),
		deployed,
		onMain: await gitSaysYes(git, 'merge-base', '--is-ancestor', tag, head),
		tag,
		// With no paths, `git diff -- ` would list every changed file.
		watchedChanges:
			config.warnWhenChanged.length === 0
				? []
				: lines(await git('diff', '--name-only', range, '--', ...config.warnWhenChanged)),
	};
}
