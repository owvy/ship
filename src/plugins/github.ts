// Deploy status on GitHub, as reporters: `githubDeployments()` shows each
// deploy as a deployment (the repository's Environments and each pull
// request's timeline), `pullRequestComments()` says "Live on acme.app" on
// each pull request that shipped.

import type { DeployFailure, Reporter, ReporterContext, TokenSource } from '../release/reporter.js';

import { githubToken, postToGitHub } from '../lib/github.js';
import { inOrder } from '../lib/in-order.js';
import { isRecord, nonEmpty } from '../lib/json.js';
import { plural } from '../lib/text.js';
import { checkToken } from './token.js';

/** Where the GitHub token is. */
export interface GitHubOptions {
	/**
	 * A secret reference or a shared key. Default `GITHUB_TOKEN`, then the
	 * `gh` sign-in. It needs `deployments: write`, and for comments
	 * `pull-requests: write`.
	 */
	readonly token?: TokenSource;
}

/** The longest description GitHub takes for a deployment status. */
const maxDescription = 140;

/** What `reads` says, and the API with the token read; an error when there is none. */
function signIn(token: TokenSource | undefined, plugin: string) {
	const reads = `the GitHub token from ${token === undefined ? 'GITHUB_TOKEN, else the gh sign-in' : checkToken(token, plugin)}`;
	// Sends to the repository's API with the token, such as `deployments`.
	const connect = async (context: ReporterContext): Promise<(path: string, body: unknown) => Promise<unknown>> => {
		const value = nonEmpty(token === undefined ? await githubToken(context.env) : await context.readToken(token));
		if (value === undefined) {
			throw new Error('no GitHub token: set GITHUB_TOKEN, sign in with `gh auth login`, or pass token.');
		}

		return async (path, body) =>
			postToGitHub(`repos/${context.repository}/${path}`, body, { fetch: context.fetch, token: value });
	};
	return { connect, reads };
}

/** The run's page in GitHub Actions, or undefined elsewhere. */
function runUrl(context: ReporterContext): string | undefined {
	const id = nonEmpty(context.env['GITHUB_RUN_ID']);
	return id === undefined ? undefined : `https://github.com/${context.repository}/actions/runs/${id}`;
}

/**
 * Shows each deploy as a deployment on GitHub: in progress, then live or
 * failed ("Live, but ..." when `afterDeploy` fails), with a link to the
 * environment's `url` and, in GitHub Actions, to the run.
 */
export function githubDeployments({ token }: GitHubOptions = {}): Reporter {
	const { connect, reads } = signIn(token, 'githubDeployments');
	return {
		name: 'GitHub deployments',
		prepare: async (context) => {
			const github = await connect(context);
			return {
				started: async () => {
					// The checks are ship's own (beforeDeploy), so GitHub must not wait for its commit statuses.
					const created = await github('deployments', {
						auto_merge: false,
						environment: context.environment,
						ref: context.commit,
						required_contexts: [],
					});
					const id = isRecord(created) ? created['id'] : undefined;
					if (typeof id !== 'number') {
						throw new TypeError("GitHub's answer has no deployment id.");
					}

					const log = runUrl(context);
					const status = async (state: 'failure' | 'in_progress' | 'success', description: string) => {
						await github(`deployments/${id}/statuses`, {
							description: description.slice(0, maxDescription),
							state,
							...(context.siteUrl !== null && { environment_url: context.siteUrl }),
							...(log !== undefined && { log_url: log }),
						});
					};
					await status('in_progress', 'Deploying');
					return {
						failed: async ({ live, reason }: DeployFailure) => status('failure', live ? `Live, but ${reason}` : reason),
						live: async () => status('success', 'Live'),
					};
				},
			};
		},
		reads,
	};
}

/** How many pull requests one deploy may comment on. */
export interface CommentOptions extends GitHubOptions {
	/** The most pull requests one deploy comments on; with more, such as a long-overdue deploy, it comments on none. Default 50. */
	readonly limit?: number;
}

/**
 * Comments "Live on acme.app" on each pull request a deploy brought live.
 * The first recorded deploy comments on none: what it brought live is unknown.
 */
export function pullRequestComments({ limit = 50, token }: CommentOptions = {}): Reporter {
	if (!Number.isSafeInteger(limit) || limit < 1) {
		throw new Error('pullRequestComments: limit must be a whole number of at least 1.');
	}

	const { connect, reads } = signIn(token, 'pullRequestComments');
	return {
		name: 'pull request comments',
		prepare: async (context) => {
			const github = await connect(context);
			return {
				shipped: async ({ commit, deployed, pullRequests, siteName, siteUrl = null }) => {
					if (deployed === null) {
						return;
					}

					if (pullRequests.length > limit) {
						context.print(`No comments on GitHub: ${pullRequests.length} pull requests went live, more than ${limit}.`);
						return;
					}

					const where = siteUrl === null ? `**${siteName}**` : `[${siteName}](${siteUrl})`;
					const log = runUrl(context);
					const logLink = log === undefined ? '' : ` ([log](${log}))`;
					const body = `:rocket: Live on ${where} with ${commit}${logLink}.`;
					await inOrder(pullRequests, async ({ number }) => github(`issues/${number}/comments`, { body }));
					if (pullRequests.length > 0) {
						context.print(`Commented on ${plural(pullRequests.length, 'pull request', 'pull requests')}.`);
					}
				},
			};
		},
		reads,
	};
}
