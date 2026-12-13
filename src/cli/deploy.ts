import { findSite, type ShipConfig, type Site } from '../config.js';
import { deployTagName, deployTagPrefix, formatPendingReport, latestDeployTag } from '../deploy-tags.js';
import { readSecret, readShipped, readSinceLastDeploy } from '../io.js';
import { failureMessage, formatReleasePreview, type ReleasePost, releasePost } from '../release-post.js';
import { postLine, postRelease, type SlackClient } from '../slack.js';
import { parseArguments } from './arguments.js';
import { CommandError, type Context, repositoryUrl } from './context.js';

/** The site named first in `positional`, or the only one configured. */
export function pickSite(config: ShipConfig, positional: readonly string[]): { key: string; site: Site } {
	const [named] = positional;
	const keys = Object.keys(config.sites);
	const key = named ?? (keys.length === 1 ? keys[0] : undefined);
	if (key === undefined) {
		throw new CommandError(
			keys.length === 0
				? 'No sites in owvy.config.ts. Add one under ship.sites.'
				: `Name the site: ${keys.join(' or ')}.`,
		);
	}

	return { key, site: findSite(config, key) };
}

async function warnIfCheckoutDiffers(context: Context, commit: string): Promise<void> {
	if ((await context.git('rev-parse', 'HEAD')) !== (await context.git('rev-parse', `${commit}^0`))) {
		context.error(
			`!! This checkout isn't at ${commit}, so pictures and release notes are read from a different commit than the one deployed.`,
		);
	}
}

/** `pending [site] [--post]`: what merged since the site's last deploy, and the post its next deploy would send. */
export async function pending(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickSite(config, positional);
	const head = `origin/${config.mainBranch}`;
	const since = await readSinceLastDeploy(context.git, config, { head, site: key });
	context.print(formatPendingReport(since, site.name));
	if (!flags.has('--post')) {
		return;
	}

	await warnIfCheckoutDiffers(context, head);
	const post = releasePost({
		...(await readShipped(context.rootDirectory, config, since, context.error)),
		commit: await context.git('rev-parse', '--short', head),
		deployed: since.deployed?.sha ?? null,
		repositoryUrl: repositoryUrl(config),
		siteName: site.name,
	});
	context.print(
		`\nThe post the next deploy sends (Slack shows *bold*, links and pictures):\n\n${formatReleasePreview(post)}`,
	);
}

/** `record <site> [commit]`: tags the deployed commit as `deploy/<site>/<time>` and pushes the tag. */
export async function record(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickSite(config, positional);
	await recordDeploy(context, key, site, await context.git('rev-parse', `${positional[1] ?? 'HEAD'}^0`));
}

/** Tags `sha` as deployed to `site` and pushes the tag; resolves to the tag. */
export async function recordDeploy(context: Context, key: string, site: Site, sha: string): Promise<string> {
	const tag = deployTagName(key, context.now());
	await context.git('tag', '--annotate', '--message', `Deployed to ${site.name}`, tag, sha);
	await context.git('push', '--quiet', 'origin', tag);
	context.print(`Recorded the deploy of ${site.name} as ${tag}.`);
	return tag;
}

/** Slack, with the bot token read from where the config says. */
export async function slackClient(config: ShipConfig): Promise<SlackClient> {
	return { channel: config.slack.channel, token: await readSecret(config.slack.token) };
}

export async function lastDeployPost(
	context: Context,
	config: ShipConfig,
	key: string,
	site: Site,
): Promise<ReleasePost> {
	const prefix = deployTagPrefix(key);
	await context.git('fetch', '--quiet', 'origin', `+refs/tags/${prefix}*:refs/tags/${prefix}*`);
	const last = latestDeployTag((await context.git('tag', '--list', `${prefix}*`)).split('\n'), key);
	if (last === null) {
		throw new CommandError(
			`No deploy of ${site.name} is recorded yet. Run \`owvy-ship record ${key}\` after deploying.`,
		);
	}

	await warnIfCheckoutDiffers(context, last);
	const since = await readSinceLastDeploy(context.git, config, { before: last, head: last, site: key });
	return releasePost({
		...(await readShipped(context.rootDirectory, config, since, context.error)),
		commit: await context.git('rev-parse', '--short', `${last}^0`),
		deployed: since.deployed?.sha ?? null,
		repositoryUrl: repositoryUrl(config),
		siteName: site.name,
	});
}

/**
 * `announce <site> [--yes]`: posts what the site's last recorded deploy
 * shipped. Shows the post and asks first, unless `--yes`.
 */
export async function announce(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickSite(config, positional);
	if (!site.announce) {
		throw new CommandError(`${site.name} doesn't post to Slack. Set announce: true for it in owvy.config.ts.`);
	}

	const post = await lastDeployPost(context, config, key, site);
	context.print(`The post for ${config.slack.channel}:\n\n${formatReleasePreview(post)}`);
	if (!flags.has('--yes') && !(await context.confirm(`\nPost it to ${config.slack.channel}?`))) {
		context.print('Not posted. (Pass --yes to post without asking.)');
		return;
	}

	await postRelease(await slackClient(config), post);
	context.print(`Posted to ${config.slack.channel}.`);
}

/** `announce-failure <site> --reason <text> [--failed-at <site>] [--commit <ref>]`: one line saying a deploy failed. */
export async function announceFailure(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { positional, values } = parseArguments(commandArguments, ['--reason', '--failed-at', '--commit']);
	const config = await context.loadConfig();
	const { key, site } = pickSite(config, positional);
	const reason = values.get('--reason');
	if (reason === undefined) {
		throw new CommandError(
			`Usage: owvy-ship announce-failure ${key} --reason <text> [--failed-at <site>] [--commit <ref>]`,
		);
	}

	const failedAt = values.get('--failed-at');
	const text = failureMessage({
		commit: await context.git('rev-parse', '--short', values.get('--commit') ?? 'HEAD'),
		...(failedAt !== undefined && { failedAt: findSite(config, failedAt).name }),
		reason,
		repositoryUrl: repositoryUrl(config),
		siteName: site.name,
	});
	await postLine(await slackClient(config), text);
	context.print(`Told ${config.slack.channel} the deploy failed.`);
}
