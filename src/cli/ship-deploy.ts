import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { type Environment, errorText, findEnvironment, type ShipConfig } from '../config.js';
import { formatPendingReport } from '../deploy-tags.js';
import { readSinceLastDeploy } from '../io.js';
import { failureMessage } from '../release-post.js';
import { missingVercelIgnores, signInChecks } from '../sign-ins.js';
import { postLine, postRelease, type SlackClient } from '../slack.js';
import { parseArguments } from './arguments.js';
import { CommandError, type Context, repositoryUrl } from './context.js';
import { type ReadyStep, readySteps, runSteps, uniqueSteps } from './deploy-steps.js';
import { channelName, lastDeployPost, pickEnvironment, recordDeploy, slackClient } from './deploy.js';
import { checkBeforeDeploy } from './env.js';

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

/** The Slack client, or null (after a warning) when the environment doesn't post or the token can't be read. */
async function readySlack(context: Context, config: ShipConfig, site: Environment): Promise<SlackClient | null> {
	if (!site.notify) {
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
	options: { config: ShipConfig; failedAt: string; reason: string; site: Environment },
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

/** The environments a deploy of `key` ships, in order: its `dependsOn`, then itself. */
function deployChain(config: ShipConfig, key: string, site: Environment): [string, Environment][] {
	const chain: [string, Environment][] = site.dependsOn.map((other) => [other, findEnvironment(config, other)]);
	chain.push([key, site]);
	for (const [name, each] of chain) {
		if (each.disabled !== null) {
			throw new CommandError(
				`${each.name} is disabled (${each.disabled}). Remove ship.environments.${name}.disabled in owvy.config.ts to deploy it again.`,
			);
		}

		if (each.deploy.length === 0) {
			throw new CommandError(
				`${each.name} has no deploy commands. Set ship.environments.${name}.deploy in owvy.config.ts.`,
			);
		}
	}

	return chain;
}

/** Runs `steps`; a failure stops the run before anything changed. */
async function runBefore(context: Context, label: string, steps: readonly ReadyStep[]): Promise<void> {
	const failed = await runSteps(context, label, steps);
	if (failed !== null) {
		throw new CommandError(`Stopped before anything changed: \`${failed.run}\` exited with ${failed.code} (above).`);
	}
}

/** Checks the sign-in of every CLI the commands call (Vercel, 1Password), so an expired one fails now, not after the checks. */
const readIfThere = async (file: string): Promise<string | null> => (existsSync(file) ? readFile(file, 'utf8') : null);

/**
 * The checks every deploy gets without asking, from the commands it will
 * run: `.vercelignore` keeps out what `.gitignore` does, each CLI the
 * commands call is signed in, and each `env` source has every required value.
 */
async function automaticChecks(
	context: Context,
	config: ShipConfig,
	chain: readonly [string, Environment][],
): Promise<void> {
	const commands = chain.flatMap(([, each]) =>
		[...each.preflight, ...each.beforeDeploy, ...each.deploy, ...each.afterDeploy].map(({ run }) => run),
	);
	const missing = missingVercelIgnores(commands, {
		gitignore: await readIfThere(path.join(context.rootDirectory, '.gitignore')),
		vercelignore: await readIfThere(path.join(context.rootDirectory, '.vercelignore')),
	});
	if (missing.length > 0) {
		throw new CommandError(
			`Stopped before anything changed: \`vercel deploy\` uploads the folder from disk and doesn't read .gitignore. Add these to .vercelignore: ${missing.join(', ')}`,
		);
	}

	for (const check of signInChecks(commands)) {
		context.print(`\n==> Signed in to the ${check.tool}?`);
		if ((await context.runCommand(check.command)) !== 0) {
			throw new CommandError(`Stopped before anything changed: the ${check.tool} isn't signed in. ${check.fix}`);
		}
	}

	for (const [key, each] of chain) {
		if (each.env !== null) {
			await checkBeforeDeploy(context, config, key);
		}
	}
}

/** Stops the run when the checkout moved while the checks ran. */
async function requireSameCheckout(context: Context, head: string): Promise<void> {
	const clean = (await context.git('status', '--porcelain')) === '';
	if (!clean || (await context.git('rev-parse', 'HEAD')) !== head) {
		throw new CommandError(
			'Stopped before anything changed: the checkout changed while the checks ran. Only the commit that was checked may ship; go back to it and deploy again.',
		);
	}
}

/** Asks to go on: a yes, or the environment's key typed out when one says `confirmByTyping`. */
async function confirmDeploy(
	context: Context,
	options: {
		chain: readonly [string, Environment][];
		flags: ReadonlySet<string>;
		key: string;
		summary: string;
		typed: string | undefined;
	},
): Promise<void> {
	const { chain, flags, key, summary, typed } = options;
	if (chain.some(([, site]) => site.confirmByTyping)) {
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

interface ReadyEnvironment {
	readonly deploy: readonly ReadyStep[];
	readonly name: string;
	readonly site: Environment;
	readonly verify: readonly ReadyStep[];
}

type ReportFailure = (failedAt: Environment, reason: string) => Promise<void>;

/** Deploys each environment in order and records it; a failed command reports and stops. */
async function shipSites(
	context: Context,
	options: { failed: ReportFailure; head: string; ready: readonly ReadyEnvironment[]; site: Environment },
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

/** Runs each environment's `afterDeploy`; a failure can't undo the deploy, so it says so loudly with `rollbackHint`. */
async function verifySites(context: Context, ready: readonly ReadyEnvironment[], failed: ReportFailure): Promise<void> {
	for (const each of ready) {
		const step = await runSteps(context, `${each.name} after deploy`, each.verify);
		if (step !== null) {
			await failed(each.site, `it is live, but \`${step.run}\` failed.`);
			const undo = each.site.rollbackHint === null ? '' : ` To undo it: ${each.site.rollbackHint}`;
			throw new CommandError(`!! ${each.site.name} is LIVE, but \`${step.run}\` exited with ${step.code}.${undo}`);
		}
	}
}

/**
 * `deploy <env> [--yes | --confirm <env>]`: on a clean, pushed main, runs
 * `preflight` and reads every secret, asks, runs `beforeDeploy`, then
 * deploys the environment's `dependsOn` and the environment itself (each
 * recorded as a deploy tag), runs `afterDeploy` and posts what shipped.
 * Everything that needs a person (sign-ins, secrets, the question) comes
 * before the long checks, and nothing changes before they pass. A failure
 * posts one line saying so. Slack never fails a deploy: its errors only warn.
 */
export async function deploy(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional, values } = parseArguments(commandArguments, ['--confirm']);
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const chain = deployChain(config, key, site);
	const problems = await checkoutProblems(context, config);
	if (problems.length > 0) {
		throw new CommandError(problems.join('\n'));
	}

	context.print(
		formatPendingReport(await readSinceLastDeploy(context.git, config, { head: 'HEAD', site: key }), site.name),
	);
	const head = await context.git('rev-parse', 'HEAD');
	await automaticChecks(context, config, chain);
	const preflight = uniqueSteps(chain.flatMap(([, each]) => each.preflight));
	await runBefore(context, 'Preflight', await readySteps(preflight));
	const checks = await readySteps(uniqueSteps(chain.flatMap(([, each]) => each.beforeDeploy)));
	const ready: ReadyEnvironment[] = [];
	for (const [name, each] of chain) {
		ready.push({ deploy: await readySteps(each.deploy), name, site: each, verify: await readySteps(each.afterDeploy) });
	}

	const slack = await readySlack(context, config, site);
	const commit = await context.git('log', '-1', '--format=%h %s');
	const names = chain.map(([, each]) => each.name).join(', then ');
	await confirmDeploy(context, {
		chain,
		flags,
		key,
		summary: `Deploy ${commit} to ${names}?`,
		typed: values.get('--confirm'),
	});
	if (checks.length > 0) {
		await runBefore(context, 'Before deploy', checks);
		await requireSameCheckout(context, head);
	}

	const failed = async (failedAt: Environment, reason: string): Promise<void> =>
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
