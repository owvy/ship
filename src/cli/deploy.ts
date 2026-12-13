import { type Environment, findEnvironment, type ShipConfig } from '../config.js';
import {
	deployTagName,
	deployTagPrefix,
	formatPendingReport,
	latestDeployTag,
	sortCommitsSinceDeploy,
} from '../deploy-tags.js';
import { readSecret, readShipped, readSinceLastDeploy } from '../io.js';
import { failureMessage, formatReleasePreview, type ReleasePost, releasePost } from '../release-post.js';
import { postLine, postRelease, type SlackClient } from '../slack.js';
import { parseArguments, revision } from './arguments.js';
import { CommandError, type Context, repositoryUrl } from './context.js';

/** The environment named first in `positional`, or the only one configured. */
export function pickEnvironment(config: ShipConfig, positional: readonly string[]): { key: string; site: Environment } {
	const [named] = positional;
	const keys = Object.keys(config.environments);
	const key = named ?? (keys.length === 1 ? keys[0] : undefined);
	if (key === undefined) {
		throw new CommandError(
			keys.length === 0
				? 'No environments in owvy.config.ts. Add one under ship.environments.'
				: `Name the environment: ${keys.join(' or ')}.`,
		);
	}

	return { key, site: findEnvironment(config, key) };
}

async function warnIfCheckoutDiffers(context: Context, commit: string): Promise<void> {
	if ((await context.git('rev-parse', 'HEAD')) !== (await context.git('rev-parse', `${commit}^0`))) {
		context.error(
			`!! This checkout isn't at ${commit}, so pictures and release notes are read from a different commit than the one deployed.`,
		);
	}
}

/**
 * `pending [env] [--post] [--json]`: what merged since the environment's last
 * deploy, and the post its next deploy would send. `--json` prints it for
 * scripts and agents.
 */
export async function pending(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const head = `origin/${config.mainBranch}`;
	const since = await readSinceLastDeploy(context.git, config, { head, site: key });
	let post: ReleasePost | null = null;
	if (flags.has('--post')) {
		await warnIfCheckoutDiffers(context, head);
		post = releasePost({
			...(await readShipped(context.rootDirectory, config, since, context.error)),
			commit: await context.git('rev-parse', '--short', head),
			deployed: since.deployed?.sha ?? null,
			repositoryUrl: repositoryUrl(config),
			siteName: site.name,
		});
	}

	if (flags.has('--json')) {
		const features = post?.features.map(({ files, number, text }) => ({
			files: files.map(({ name }) => name),
			number,
			text,
		}));
		const report = {
			site: { key, name: site.name },
			...since,
			...sortCommitsSinceDeploy(since.commits),
			post: post === null ? null : { features, header: post.header.text },
		};
		context.print(JSON.stringify(report, null, 2));
		return;
	}

	context.print(formatPendingReport(since, site.name));
	if (post !== null) {
		context.print(
			`\nThe post the next deploy sends (Slack shows *bold*, links and pictures):\n\n${formatReleasePreview(post)}`,
		);
	}
}

/** `record <env> [commit]`: tags the deployed commit as `deploy/<env>/<time>` and pushes the tag. */
export async function record(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const commit = revision(positional[1] ?? 'HEAD', 'The commit');
	await recordDeploy(context, key, site, await context.git('rev-parse', `${commit}^0`));
}

/** Tags `sha` as deployed to `site` and pushes the tag; resolves to the tag. */
export async function recordDeploy(context: Context, key: string, site: Environment, sha: string): Promise<string> {
	const tag = deployTagName(key, context.now());
	await context.git('tag', '--annotate', '--message', `Deployed to ${site.name}`, tag, sha);
	await context.git('push', '--quiet', 'origin', tag);
	context.print(`Recorded the deploy of ${site.name} as ${tag}.`);
	return tag;
}

/** The channel releases are posted to, for messages. */
export const channelName = (config: ShipConfig): string => config.notify.slack?.channel ?? 'Slack';

/** Slack, with the bot token read from where the config says. */
export async function slackClient(config: ShipConfig): Promise<SlackClient> {
	const slack = config.notify.slack;
	if (slack === null) {
		throw new CommandError('Nowhere to post: set ship.notify.slack in owvy.config.ts.');
	}

	return { channel: slack.channel, token: await readSecret(slack.token) };
}

export async function lastDeployPost(
	context: Context,
	config: ShipConfig,
	key: string,
	site: Environment,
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
 * `announce <env> [--yes]`: posts what the environment's last recorded deploy
 * shipped. Shows the post and asks first, unless `--yes`.
 */
export async function announce(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	if (!site.notify) {
		throw new CommandError(`${site.name} doesn't post to Slack. Set notify: true for it in owvy.config.ts.`);
	}

	const post = await lastDeployPost(context, config, key, site);
	context.print(`The post for ${channelName(config)}:\n\n${formatReleasePreview(post)}`);
	if (!flags.has('--yes') && !(await context.confirm(`\nPost it to ${channelName(config)}?`))) {
		context.print('Not posted. (Pass --yes to post without asking.)');
		return;
	}

	await postRelease(await slackClient(config), post);
	context.print(`Posted to ${channelName(config)}.`);
}

/** `announce-failure <env> --reason <text> [--failed-at <env>] [--commit <ref>]`: one line saying a deploy failed. */
export async function announceFailure(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { positional, values } = parseArguments(commandArguments, ['--reason', '--failed-at', '--commit']);
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const reason = values.get('--reason');
	if (reason === undefined) {
		throw new CommandError(
			`Usage: owvy-ship announce-failure ${key} --reason <text> [--failed-at <env>] [--commit <ref>]`,
		);
	}

	const failedAt = values.get('--failed-at');
	const commit = revision(values.get('--commit') ?? 'HEAD', '--commit');
	const text = failureMessage({
		commit: await context.git('rev-parse', '--short', commit),
		...(failedAt !== undefined && { failedAt: findEnvironment(config, failedAt).name }),
		reason,
		repositoryUrl: repositoryUrl(config),
		siteName: site.name,
	});
	await postLine(await slackClient(config), text);
	context.print(`Told ${channelName(config)} the deploy failed.`);
}
