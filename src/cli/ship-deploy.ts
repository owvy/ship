import { errorText, type ShipConfig, type Site } from '../config.js';
import { formatPendingReport } from '../deploy-tags.js';
import { readSinceLastDeploy } from '../io.js';
import { failureMessage } from '../release-post.js';
import { postLine, postRelease, type SlackClient } from '../slack.js';
import { parseArguments } from './arguments.js';
import { CommandError, type Context, repositoryUrl } from './context.js';
import { channelName, lastDeployPost, pickSite, recordDeploy, slackClient } from './deploy.js';

/** Why the checkout can't be deployed: it must be a clean main branch that matches origin. */
async function checkoutProblems(context: Context, config: ShipConfig): Promise<string[]> {
	const main = config.mainBranch;
	await context.git('fetch', '--quiet', 'origin', main);
	const problems: string[] = [];
	if ((await context.git('rev-parse', '--abbrev-ref', 'HEAD')) !== main) {
		problems.push(`Switch to ${main} first.`);
	}

	if ((await context.git('status', '--porcelain')) !== '') {
		problems.push('Commit or stash your changes first.');
	}

	if ((await context.git('rev-parse', 'HEAD')) !== (await context.git('rev-parse', `origin/${main}`))) {
		problems.push(`${main} doesn't match origin/${main}: pull or push first.`);
	}

	return problems;
}

/** The Slack client, or null (after a warning) when the site doesn't post or the token can't be read. */
async function readySlack(context: Context, config: ShipConfig, site: Site): Promise<SlackClient | null> {
	if (!site.announce) {
		return null;
	}

	try {
		return await slackClient(config);
	} catch (error) {
		context.error(`!! No ${channelName(config)} post this time: ${errorText(error)}`);
		return null;
	}
}

/**
 * `deploy <site> [--yes]`: runs the site's deploy command on a clean,
 * pushed main, then records the deploy and posts what it shipped. A failed
 * command posts one line saying so. Slack never fails a deploy: its errors
 * only warn.
 */
export async function deploy(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickSite(config, positional);
	if (site.deploy === null) {
		throw new CommandError(`${site.name} has no deploy command. Set ship.sites.${key}.deploy in owvy.config.ts.`);
	}

	const problems = await checkoutProblems(context, config);
	if (problems.length > 0) {
		throw new CommandError(problems.join('\n'));
	}

	const since = await readSinceLastDeploy(context.git, config, { head: 'HEAD', site: key });
	context.print(formatPendingReport(since, site.name));
	const commit = await context.git('log', '-1', '--format=%h %s');
	if (!flags.has('--yes') && !(await context.confirm(`\nDeploy ${commit} to ${site.name} with \`${site.deploy}\`?`))) {
		throw new CommandError('Stopped. Nothing was changed.');
	}

	const slack = await readySlack(context, config, site);
	const code = await context.runCommand(site.deploy);
	if (code !== 0) {
		if (slack !== null) {
			const text = failureMessage({
				commit: commit.split(' ', 1)[0] ?? '',
				reason: `\`${site.deploy}\` exited with ${code}.`,
				repositoryUrl: repositoryUrl(config),
				siteName: site.name,
			});
			try {
				await postLine(slack, text);
			} catch (error) {
				context.error(`!! Could not tell ${channelName(config)} the deploy failed: ${errorText(error)}`);
			}
		}

		throw new CommandError(`\`${site.deploy}\` exited with ${code}. ${site.name} may be half deployed; check it.`);
	}

	await recordDeploy(context, key, site, await context.git('rev-parse', 'HEAD'));
	if (slack !== null) {
		try {
			await postRelease(slack, await lastDeployPost(context, config, key, site));
			context.print(`Posted the release to ${channelName(config)}.`);
		} catch (error) {
			context.error(`!! ${site.name} is live, but the ${channelName(config)} post failed: ${errorText(error)}`);
		}
	}

	context.print(`\nDone: ${commit} is on ${site.name}.`);
}
