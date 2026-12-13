// How a deploy is recorded, and what merged since, free of I/O.
//
// The record is an annotated git tag per site and deploy,
// `deploy/<site>/<UTC date>-<UTC time>`, pushed to origin. It needs no
// commit on main, and every clone sees it with `git fetch --tags`.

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
	readonly title: string;
}

/** What merged since a site's last deploy, as `readSinceLastDeploy` reads it. */
export interface SinceLastDeploy {
	/** First-parent commits since the deploy, newest first. */
	readonly commits: readonly Commit[];
	/** The deployed commit, or null when no deploy is recorded. */
	readonly deployed: Commit | null;
	/** False when the deployed commit is no longer on the main branch. */
	readonly onMain: boolean;
	/** The deploy tag, or null when no deploy is recorded. */
	readonly tag: string | null;
	/** Files changed since (added, edited or deleted), for each label of the config's `riskyFiles`. */
	readonly riskyFiles: Readonly<Record<string, readonly string[]>>;
}

const pullRequestSubject = /^(?<title>.*) \(#(?<number>\d+)\)$/;
const tagTime = /^\d{4}-\d{2}-\d{2}-\d{6}$/;

const count = (amount: number, one: string, many: string): string => `${amount} ${amount === 1 ? one : many}`;

/** Every deploy tag of `site` starts with this. */
export const deployTagPrefix = (site: string): string => `deploy/${site}/`;

/**
 * The tag for a deploy of `site` at `instant`, in UTC, such as
 * `deploy/app/2026-11-15-083012`. Names sort in the order deploys happened.
 */
export function deployTagName(site: string, instant: Date): string {
	const [date = '', time = ''] = instant.toISOString().split('T', 2);
	return `${deployTagPrefix(site)}${date}-${time.slice(0, 8).replaceAll(':', '')}`;
}

/** When the deploy `tag` happened, from its name: `2026-11-15 08:30 UTC`. */
export function deployTagTime(tag: string): string {
	const match = /(?<date>\d{4}-\d{2}-\d{2})-(?<hours>\d{2})(?<minutes>\d{2})\d{2}$/.exec(tag);
	if (match?.groups === undefined) {
		throw new TypeError(`${tag} is not a deploy tag.`);
	}

	const { date = '', hours = '', minutes = '' } = match.groups;
	return `${date} ${hours}:${minutes} UTC`;
}

/** The newest of `tags` that records a deploy of `site`, or null. */
export function latestDeployTag(tags: readonly string[], site: string): string | null {
	const prefix = deployTagPrefix(site);
	return (
		tags
			.filter((tag) => tag.startsWith(prefix) && tagTime.test(tag.slice(prefix.length)))
			.toSorted((a, b) => a.localeCompare(b))
			.at(-1) ?? null
	);
}

/**
 * Splits commits into the pull requests they merged and the commits pushed
 * without one, both keeping the order given.
 */
export function sortCommitsSinceDeploy(commits: readonly Commit[]): {
	otherCommits: Commit[];
	pullRequests: MergedPullRequest[];
} {
	const pullRequests: MergedPullRequest[] = [];
	const otherCommits: Commit[] = [];
	for (const commit of commits) {
		const groups = pullRequestSubject.exec(commit.subject)?.groups;
		if (groups === undefined) {
			otherCommits.push(commit);
		} else {
			pullRequests.push({ date: commit.date, number: Number(groups['number']), title: groups['title'] ?? '' });
		}
	}

	return { otherCommits, pullRequests };
}

/** The report `owvy-ship pending` prints for the site named `siteName`. */
export function formatPendingReport(since: SinceLastDeploy, siteName: string): string {
	const { commits, deployed, onMain, riskyFiles, tag } = since;
	if (tag === null || deployed === null) {
		return `No deploy of ${siteName} is recorded yet. \`owvy-ship record\` records one as a git tag.`;
	}

	const lines = [
		`Last deploy of ${siteName}: ${deployTagTime(tag)} (tag ${tag})`,
		`It shipped ${deployed.sha} ${deployed.subject}`,
		'',
	];
	if (!onMain) {
		lines.push(
			'!! That commit is no longer on the default branch (its history was rewritten), so the list below counts from where the two split.',
			'',
		);
	}

	if (commits.length === 0) {
		lines.push(`Nothing has merged since. ${siteName} runs the default branch.`);
		return lines.join('\n');
	}

	const { otherCommits, pullRequests } = sortCommitsSinceDeploy(commits);
	lines.push(`${count(pullRequests.length, 'pull request', 'pull requests')} merged since:`);
	for (const { date, number, title } of pullRequests) {
		lines.push(`  #${number}  ${date}  ${title}`);
	}

	if (otherCommits.length > 0) {
		lines.push('', `${count(otherCommits.length, 'commit', 'commits')} without a pull request:`);
		for (const { date, sha, subject } of otherCommits) {
			lines.push(`  ${sha}  ${date}  ${subject}`);
		}
	}

	for (const [label, files] of Object.entries(riskyFiles)) {
		if (files.length > 0) {
			lines.push(
				'',
				`!! ${label} changed since the last deploy (${files.length}):`,
				...files.map((file) => `  ${file}`),
			);
		}
	}

	return lines.join('\n');
}
