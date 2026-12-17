import type { Context } from '../cli/context.js';

import { parseArguments } from '../cli/arguments.js';
import {
	type Environment,
	pickEnvironment,
	repositoryUrl,
	type ShipConfig,
	type SlackSettings,
} from '../config/config.js';
import { warnIfCheckoutDiffers } from '../deploy/pending.js';
import { landedCommit, readSinceLastDeploy } from '../deploy/since.js';
import { fetchDeployTags, latestDeployTag } from '../deploy/tags.js';
import { describeSharedKey, isKeyReference, readSharedKey } from '../keys/keys.js';
import { CommandError } from '../lib/errors.js';
import { formatReleasePreview, type ReleasePost, releasePost } from './post.js';
import { readShipped } from './shipped.js';
import { postRelease, type SlackClient } from './slack.js';

/** The channel releases are posted to, for messages. */
export const channelName = (config: ShipConfig): string => config.notify.slack?.channel ?? 'Slack';

/** Where the bot token is read from, for messages: the reference, or the shared key and its place. */
export const describeToken = (token: SlackSettings['token']): string =>
	isKeyReference(token) ? describeSharedKey(token) : token;

/** The bot token: a secret reference, or a shared key read from its place. Never printed. */
async function readToken(context: Context, token: SlackSettings['token']): Promise<string> {
	if (!isKeyReference(token)) {
		return context.plugins.readSecret(token);
	}

	const value = await readSharedKey(context.plugins, token);
	context.mask(value);
	return value;
}

/** Slack, with the bot token read from where the config says. */
export async function slackClient(context: Context, config: ShipConfig): Promise<SlackClient> {
	const slack = config.notify.slack;
	if (slack === null) {
		throw new CommandError('Nowhere to post: set notify.slack in ship.config.ts.');
	}

	return { channel: slack.channel, fetch: context.plugins.fetch, token: await readToken(context, slack.token) };
}

/** The post for the environment's last recorded deploy, with media read from this checkout. */
export async function lastDeployPost(
	context: Context,
	config: ShipConfig,
	key: string,
	site: Environment,
): Promise<ReleasePost> {
	const last = latestDeployTag(await fetchDeployTags(context.git, key, config.defaultBranch), key);
	if (last === null) {
		throw new CommandError(
			`No deploy of ${site.name} is recorded yet. Run \`owvy-ship record ${key}\` after deploying.`,
		);
	}

	await warnIfCheckoutDiffers(context, last);
	// Deployed before it merged: the commit that merged it names the pull request, the deployed one may not.
	const head = (await landedCommit(context.git, last, `origin/${config.defaultBranch}`)) ?? last;
	const since = await readSinceLastDeploy(context.git, config, { before: last, head, site: key });
	return releasePost({
		...(await readShipped(context.rootDirectory, config, since, context.error)),
		commit: await context.git('rev-parse', '--short', `${head}^0`),
		deployed: (since.landed ?? since.deployed)?.sha ?? null,
		repositoryUrl: repositoryUrl(config),
		siteName: site.name,
		siteUrl: site.url,
	});
}

/**
 * `notify <env> [--yes]`: posts what the environment's last recorded deploy
 * shipped, such as after a deploy whose Slack post failed. Shows the post and
 * asks first, unless `--yes`.
 */
export async function notify(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments, { switches: ['--yes'] });
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	if (!site.notify) {
		throw new CommandError(`${site.name} doesn't post to Slack. Set notify: true for it in ship.config.ts.`);
	}

	const post = await lastDeployPost(context, config, key, site);
	const channel = channelName(config);
	context.print(`The post for ${channel}:\n\n${formatReleasePreview(post)}`);
	if (!flags.has('--yes') && !(await context.confirm(`\nPost it to ${channel}?`))) {
		context.print('Not posted. (Pass --yes to post without asking.)');
		return;
	}

	const slack = await slackClient(context, config);
	await context.waitFor(`Posting to ${channel}`, async () => postRelease(slack, post));
	context.print(`Posted to ${channel}.`);
}
