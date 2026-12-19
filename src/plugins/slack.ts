// The release post in Slack, as a reporter: `reportTo: [slack({ channel })]`.

import type { Reporter, TokenSource } from '../release/reporter.js';

import { failureMessage, formatReleasePreview, releasePost, rollbackMessage } from '../release/post.js';
import { postLine, postRelease, type SlackClient } from '../release/slack.js';
import { checkToken } from './token.js';

/** Where the release post goes. */
export interface SlackOptions {
	/** Channel the bot posts to; the bot must be a member. Default `#release`. */
	readonly channel?: string;
	/**
	 * Where the bot token is (`chat:write` and `files:write`):
	 * `op://vault/item/field` (1Password CLI), `env:NAME` (an environment
	 * variable), `cmd:<command>` (whatever the command prints), or a shared
	 * key of a keys plugin, such as `slack.SLACK_BOT_TOKEN`. Default
	 * `env:SLACK_BOT_TOKEN`.
	 */
	readonly token?: TokenSource;
}

/**
 * Posts each deploy's release to Slack: one message listing what shipped,
 * and a reply per pull request with screenshots or a `release.md`. A failed
 * deploy gets one line saying so.
 */
export function slack({ channel = '#release', token = 'env:SLACK_BOT_TOKEN' }: SlackOptions = {}): Reporter {
	const name = `Slack ${channel}`;
	return {
		name,
		prepare: async (context) => {
			const client: SlackClient = { channel, fetch: context.fetch, token: await context.readToken(token) };
			const failed = async ({ failedAt, live, reason }: { failedAt: string; live: boolean; reason: string }) => {
				await postLine(
					client,
					failureMessage({
						commit: context.commit.slice(0, 7),
						failedAt,
						reason: live ? `it is live, but ${reason}` : reason,
						repositoryUrl: `https://github.com/${context.repository}`,
						siteName: context.siteName,
					}),
				);
			};
			return {
				rolledBack: async (rollback) => {
					const repositoryUrl = `https://github.com/${context.repository}`;
					await postLine(client, rollbackMessage({ ...rollback, repositoryUrl, siteName: context.siteName }));
				},
				shipped: async (release) => {
					await context.waitFor(`Posting to ${channel}`, async () => postRelease(client, releasePost(release)));
					context.print(`Posted the release to ${channel}.`);
				},
				started: () => ({ failed }),
				stopped: failed,
			};
		},
		preview: (release) => formatReleasePreview(releasePost(release)),
		reads: `the Slack token from ${checkToken(token, 'slack')}`,
	};
}
