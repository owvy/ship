import { errorText, type ShipConfig, type Site } from '../config.js';
import { formatPendingReport } from '../deploy-tags.js';
import { readSinceLastDeploy } from '../io.js';
import { failureMessage } from '../release-post.js';
import { postLine, postRelease, type SlackClient } from '../slack.js';
import { parseArguments } from './arguments.js';
import { CommandError, type Context, repositoryUrl } from './context.js';
import { type ReadyStep, readySteps, runSteps, uniqueSteps } from './deploy-steps.js';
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

/** Posts one line saying the deploy failed; a Slack error only warns. */
async function postFailure(
	context: Context,
	slack: SlackClient | null,
	options: { config: ShipConfig; failedAt: string; reason: string; site: Site },
): Promise<void> {
	if (slack === null) {
		return;
	}

	const text = failureMessage({
		commit: (await context.git('rev-parse', '--short', 'HEAD')).trim(),
		failedAt: options.failedAt,
		reason: options.reason,
		repositoryUrl: repositoryUrl(options.config),
		siteName: options.site.name,
	});
	try {
		await postLine(slack, text);
	} catch (error) {
		context.error(`!! Could not tell ${channelName(options.config)} the deploy failed: ${errorText(error)}`);
	}
}

/** The sites a deploy of `key` ships, in order: its `first` site, then itself. */
function deployChain(config: ShipConfig, key: string, site: Site): [string, Site][] {
	const first = site.first === null ? undefined : config.sites[site.first];
	const chain: [string, Site][] = first === undefined || site.first === null ? [] : [[site.first, first]];
	chain.push([key, site]);
	for (const [name, each] of chain) {
		if (each.deploy.length === 0) {
			throw new CommandError(`${each.name} has no deploy commands. Set ship.sites.${name}.deploy in owvy.config.ts.`);
		}
	}

	return chain;
}

/** Runs every site's checks; any failure, or a checkout that changed meanwhile, stops the run. */
async function runChecks(context: Context, chain: readonly [string, Site][], head: string): Promise<void> {
	const checks = uniqueSteps(chain.flatMap(([, site]) => site.checks));
	if (checks.length === 0) {
		return;
	}

	const failed = await runSteps(context, 'Before shipping', await readySteps(checks));
	if (failed !== null) {
		throw new CommandError(`Stopped before anything changed: \`${failed.run}\` exited with ${failed.code} (above).`);
	}

	const clean = (await context.git('status', '--porcelain')) === '';
	if (!clean || (await context.git('rev-parse', 'HEAD')) !== head) {
		throw new CommandError(
			'Stopped before anything changed: the checkout changed while the checks ran. Only the commit that was checked may ship; go back to it and deploy again.',
		);
	}
}

/** Asks to go on: a yes, or the site's key typed out when a site says `confirm: 'type'`. */
async function confirmDeploy(
	context: Context,
	options: {
		chain: readonly [string, Site][];
		flags: ReadonlySet<string>;
		key: string;
		summary: string;
		typed: string | undefined;
	},
): Promise<void> {
	const { chain, flags, key, summary, typed } = options;
	if (chain.some(([, site]) => site.confirm === 'type')) {
		const answer = typed ?? (await context.ask(`\n${summary}\nType ${key} to go on: `));
		if (answer !== key) {
			throw new CommandError(`Stopped. Nothing was changed. (Without a terminal, pass --confirm ${key}.)`);
		}

		return;
	}

	if (!flags.has('--yes') && !(await context.confirm(`\n${summary}`))) {
		throw new CommandError('Stopped. Nothing was changed.');
	}
}

interface ReadySite {
	readonly deploy: readonly ReadyStep[];
	readonly name: string;
	readonly site: Site;
	readonly verify: readonly ReadyStep[];
}

type ReportFailure = (failedAt: Site, reason: string) => Promise<void>;

/** Ships each site in order and records it; a failed command reports and stops. */
async function shipSites(
	context: Context,
	options: { failed: ReportFailure; head: string; ready: readonly ReadySite[]; site: Site },
): Promise<void> {
	const { failed, head, ready, site } = options;
	for (const each of ready) {
		const step = await runSteps(context, each.name, each.deploy);
		if (step !== null) {
			await failed(each.site, `\`${step.run}\` exited with ${step.code}.`);
			const untouched = each.site === site ? '' : ` ${site.name} wasn't changed.`;
			throw new CommandError(
				`\`${step.run}\` exited with ${step.code}. ${each.site.name} may be half deployed; check it.${untouched}`,
			);
		}

		await recordDeploy(context, each.name, each.site, head);
	}
}

/** Runs each site's `verify`; a failure can't undo the deploy, so it says so loudly and names `rollback`. */
async function verifySites(context: Context, ready: readonly ReadySite[], failed: ReportFailure): Promise<void> {
	for (const each of ready) {
		const step = await runSteps(context, `${each.name} verify`, each.verify);
		if (step !== null) {
			await failed(each.site, `it is live, but \`${step.run}\` failed.`);
			const undo = each.site.rollback === null ? '' : ` To undo it: ${each.site.rollback}`;
			throw new CommandError(`!! ${each.site.name} is LIVE, but \`${step.run}\` exited with ${step.code}.${undo}`);
		}
	}
}

/**
 * `deploy <site> [--yes | --confirm <site>]`: on a clean, pushed main, runs
 * the checks, reads every secret, asks, then ships the site's `first` site
 * and the site itself (each recorded as a deploy tag), runs `verify` and
 * posts what shipped. Nothing changes before the question. A failure posts
 * one line saying so. Slack never fails a deploy: its errors only warn.
 */
export async function deploy(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional, values } = parseArguments(commandArguments, ['--confirm']);
	const config = await context.loadConfig();
	const { key, site } = pickSite(config, positional);
	const chain = deployChain(config, key, site);
	const problems = await checkoutProblems(context, config);
	if (problems.length > 0) {
		throw new CommandError(problems.join('\n'));
	}

	context.print(
		formatPendingReport(await readSinceLastDeploy(context.git, config, { head: 'HEAD', site: key }), site.name),
	);
	const head = await context.git('rev-parse', 'HEAD');
	await runChecks(context, chain, head);
	const ready: ReadySite[] = [];
	for (const [name, each] of chain) {
		ready.push({ deploy: await readySteps(each.deploy), name, site: each, verify: await readySteps(each.verify) });
	}

	const commit = await context.git('log', '-1', '--format=%h %s');
	const names = chain.map(([, each]) => each.name).join(', then ');
	await confirmDeploy(context, {
		chain,
		flags,
		key,
		summary: `Deploy ${commit} to ${names}?`,
		typed: values.get('--confirm'),
	});
	const slack = await readySlack(context, config, site);
	const failed = async (failedAt: Site, reason: string): Promise<void> =>
		postFailure(context, slack, { config, failedAt: failedAt.name, reason, site });
	await shipSites(context, { failed, head, ready, site });
	await verifySites(context, ready, failed);
	if (slack !== null) {
		try {
			await postRelease(slack, await lastDeployPost(context, config, key, site));
			context.print(`Posted the release to ${channelName(config)}.`);
		} catch (error) {
			context.error(`!! ${site.name} is live, but the ${channelName(config)} post failed: ${errorText(error)}`);
		}
	}

	context.print(`\nDone: ${commit} is on ${names}.`);
}
