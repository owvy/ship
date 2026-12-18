// Shows deploys on GitHub: as deployments (the repository's Environments and
// each pull request's timeline) and as a comment on each pull request that
// went live. GitHub never fails a deploy: what it refuses is only a warning.

import type { Context } from '../cli/context.js';

import { type Environment, repositoryUrl, type ShipConfig } from '../config/config.js';
import { readSinceLastDeploy, sortCommitsSinceDeploy } from '../deploy/since.js';
import { fetchDeployTags, latestDeployTag } from '../deploy/tags.js';
import { githubToken, postToGitHub } from '../lib/github.js';
import { inOrder } from '../lib/in-order.js';
import { isRecord, nonEmpty } from '../lib/json.js';
import { errorText, plural } from '../lib/text.js';

/** The longest description GitHub takes for a deployment status. */
const maxDescription = 140;

/** The most pull requests one deploy comments on; a first deploy in months shouldn't notify everyone. */
const maxComments = 50;

type DeploymentState = 'failure' | 'in_progress' | 'success';

/** Tells GitHub how a started deploy goes; does nothing when it isn't reported. Never throws. */
export type DeploymentReport = (state: DeploymentState, description: string) => Promise<void>;

/** Sends to this repository's API with the token found, or null when nothing is reported. */
export type GitHubReporter = ((path: string, body: unknown) => Promise<unknown>) | null;

const unreported: DeploymentReport = async () => {
	// Nothing to report to.
};

const reportsTo = (site: Environment): boolean => site.githubDeployments || site.commentOnPullRequests;

/** The run's page in GitHub Actions, or undefined elsewhere. */
function runUrl(context: Context, config: ShipConfig): string | undefined {
	const id = nonEmpty(context.plugins.env['GITHUB_RUN_ID']);
	return id === undefined ? undefined : `${repositoryUrl(config)}/actions/runs/${id}`;
}

/** GitHub for `sites`, or null (after a warning) when none is reported or there is no token. */
export async function githubReporter(
	context: Context,
	config: ShipConfig,
	sites: readonly Environment[],
): Promise<GitHubReporter> {
	if (sites.every((site) => !reportsTo(site))) {
		return null;
	}

	const token = nonEmpty(await githubToken(context.plugins.env));
	if (token === undefined) {
		context.error('!! This deploy is not shown on GitHub: set GITHUB_TOKEN, or sign in with `gh auth login`.');
		return null;
	}

	return async (path, body) =>
		postToGitHub(`repos/${config.repository}/${path}`, body, { fetch: context.plugins.fetch, token });
}

/** Opens a GitHub deployment of `commit` to the environment `key`, in progress; what it returns reports how it ends. */
export async function startDeployment(
	context: Context,
	config: ShipConfig,
	github: GitHubReporter,
	deploy: { readonly commit: string; readonly key: string; readonly site: Environment },
): Promise<DeploymentReport> {
	const { commit, key, site } = deploy;
	if (github === null || !site.githubDeployments) {
		return unreported;
	}

	const warn = (error: unknown): void => {
		context.error(`!! GitHub doesn't show this deploy of ${site.name}: ${errorText(error)}`);
	};
	try {
		// The checks are ship's own (beforeDeploy), so GitHub must not wait for its commit statuses.
		const created = await github('deployments', {
			auto_merge: false,
			environment: key,
			ref: commit,
			required_contexts: [],
		});
		const id = isRecord(created) ? created['id'] : undefined;
		if (typeof id !== 'number') {
			throw new TypeError('its answer has no deployment id.');
		}

		const log = runUrl(context, config);
		const report: DeploymentReport = async (state, description) => {
			try {
				await github(`deployments/${id}/statuses`, {
					description: description.slice(0, maxDescription),
					state,
					...(site.url !== null && { environment_url: site.url }),
					...(log !== undefined && { log_url: log }),
				});
			} catch (error) {
				warn(error);
			}
		};
		await report('in_progress', 'Deploying');
		return report;
	} catch (error) {
		warn(error);
		return unreported;
	}
}

/** What ship writes on a pull request that went live. */
function liveComment(context: Context, config: ShipConfig, site: Environment, commit: string): string {
	const where = site.url === null ? `**${site.name}**` : `[${site.name}](${site.url})`;
	const log = runUrl(context, config);
	const more = log === undefined ? '' : ` ([log](${log}))`;
	return `:rocket: Live on ${where} with ${commit}${more}.`;
}

/** Comments on each pull request the last recorded deploy of `key` brought live. A refused comment only warns. */
export async function commentOnShipped(
	context: Context,
	config: ShipConfig,
	github: GitHubReporter,
	{ commit, key, site }: { readonly commit: string; readonly key: string; readonly site: Environment },
): Promise<void> {
	if (github === null || !site.commentOnPullRequests) {
		return;
	}

	try {
		const last = latestDeployTag(await fetchDeployTags(context.git, key), key);
		// Without its own tag, this deploy would be taken for the one before, whose pull requests have their comment.
		if (last === null || (await context.git('rev-parse', `${last}^0`)) !== commit) {
			return;
		}

		const since = await readSinceLastDeploy(context.git, config, { before: last, head: last, site: key });
		const { pullRequests } = sortCommitsSinceDeploy(since.commits);
		if (pullRequests.length > maxComments) {
			context.print(`No comments on GitHub: ${pullRequests.length} pull requests went live, more than ${maxComments}.`);
			return;
		}

		const body = liveComment(context, config, site, commit);
		await inOrder(pullRequests, async ({ number }) => github(`issues/${number}/comments`, { body }));
		if (pullRequests.length > 0) {
			context.print(`Commented on ${plural(pullRequests.length, 'pull request', 'pull requests')}.`);
		}
	} catch (error) {
		context.error(`!! ${site.name} is live, but not every pull request got its comment: ${errorText(error)}`);
	}
}
