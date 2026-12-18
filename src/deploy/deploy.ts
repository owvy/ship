import type { Context } from '../cli/context.js';

import { shippedActions } from '../changelog/actions.js';
import { parseArguments } from '../cli/arguments.js';
import {
	type Environment,
	findEnvironment,
	pickEnvironment,
	repositoryUrl,
	type ShipConfig,
} from '../config/config.js';
import { type DeploySync, type PreparedEnvironment, syncForDeploy } from '../keys/env.js';
import { CommandError } from '../lib/errors.js';
import { inOrder } from '../lib/in-order.js';
import { errorText } from '../lib/text.js';
import { channelName, describeToken, lastDeployPost, slackClient } from '../release/notify.js';
import { failureMessage } from '../release/post.js';
import { postLine, postRelease, type SlackClient } from '../release/slack.js';
import { automaticChecks, type Chain, chainCommands, checkoutProblems, envChecks } from './checks.js';
import { formatPendingReport } from './pending.js';
import { formatDeployPlan } from './plan.js';
import { recordDeploy } from './record.js';
import { signInChecks } from './sign-ins.js';
import { readSinceLastDeploy } from './since.js';
import {
	type EnvironmentStep,
	howItEnded,
	type ReadyStep,
	readySteps,
	runSteps,
	type Saved,
	shownStep,
	type StepReaders,
	uniqueSteps,
	wasStopped,
} from './steps.js';
import { fetchDeployTags, instantAfter, latestDeployTag } from './tags.js';
import { vercelIgnoreProblem } from './vercel-ignore.js';

/** The Slack client, or null (after a warning) when the environment doesn't post or the token can't be read. */
async function readySlack(context: Context, config: ShipConfig, site: Environment): Promise<SlackClient | null> {
	if (!site.notify) {
		return null;
	}

	try {
		return await slackClient(context, config);
	} catch (error) {
		context.error(`!! No ${channelName(config)} post this time: ${errorText(error)}`);
		return null;
	}
}

/** Posts one line saying the deploy failed; a Slack error only warns. */
async function postFailure(
	context: Context,
	slack: SlackClient | null,
	options: {
		readonly config: ShipConfig;
		readonly failedAt: string;
		readonly reason: string;
		readonly site: Environment;
	},
): Promise<void> {
	if (slack === null) {
		return;
	}

	const text = failureMessage({
		commit: await context.git('rev-parse', '--short', 'HEAD'),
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

/** Every `beforeDeploy` step of `chain`, each once, with the environment whose keys it reads. */
const beforeDeploySteps = (chain: Chain): EnvironmentStep[] =>
	uniqueSteps(
		chain.flatMap(([environment, each]) => each.beforeDeploy.map((step) => ({ environment, site: each.name, step }))),
	);

/** The environments a deploy of `key` ships, in order: its `dependsOn`, then itself. */
function deployChain(config: ShipConfig, key: string, site: Environment): Chain {
	const chain: Chain = [
		...site.dependsOn.map((other) => [other, findEnvironment(config, other)] as const),
		[key, site],
	];
	for (const [name, each] of chain) {
		if (each.disabled !== null) {
			throw new CommandError(
				`${each.name} is disabled (${each.disabled}). Remove environments.${name}.disabled in ship.config.ts to deploy it again.`,
			);
		}

		if (each.deploy.length === 0) {
			throw new CommandError(`${each.name} has no deploy commands. Set environments.${name}.deploy in ship.config.ts.`);
		}
	}

	return chain;
}

/** Reads a step's values: keys from what the checks read from the environment's keys, the rest as secrets. */
function stepReaders(context: Context, prepared: PreparedEnvironment | undefined): StepReaders {
	return {
		key: ({ key }) => {
			const value = prepared?.values.get(key);
			if (value === undefined) {
				throw new Error(`${key} is not in ${prepared?.source ?? 'its keys'}.`);
			}

			return value;
		},
		secret: context.plugins.readSecret,
	};
}

/** Runs `steps`; a failure stops the run before anything changed. */
async function runBefore(context: Context, label: string, steps: readonly ReadyStep[]): Promise<void> {
	const { failed } = await runSteps(context, label, steps);
	if (failed !== null) {
		throw new CommandError(`Stopped before anything changed: ${howItEnded(failed)} (above).`);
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

/**
 * What the question shows: where it goes, then the branch and the commit
 * on lines of their own, so a commit subject never reads as part of the
 * question, and the beforeDeploy commands a `--skip-before-deploy` skips.
 */
function deploySummary(options: {
	readonly branch: string;
	readonly commit: string;
	readonly names: string;
	readonly skipped: readonly string[];
}): string {
	const { branch, commit, names, skipped } = options;
	return [
		`Deploy to ${names}`,
		`  branch  ${branch === '' ? 'none (detached HEAD)' : branch}`,
		`  commit  ${commit}`,
		...(skipped.length === 0 ? [] : [`  WITHOUT beforeDeploy (${skipped.join(', ')})`]),
	].join('\n');
}

/** Asks to go on: a yes, or the environment's key typed out when one says `confirmByTyping`. */
async function confirmDeploy(
	context: Context,
	options: {
		readonly chain: Chain;
		readonly flags: ReadonlySet<string>;
		readonly key: string;
		readonly summary: string;
		readonly typed: string | undefined;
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

	if (!flags.has('--yes') && !(await context.confirm(`\n${summary}\nGo on?`))) {
		throw new CommandError('Stopped. Nothing was changed.');
	}
}

interface ReadyEnvironment {
	readonly deploy: readonly ReadyStep[];
	readonly name: string;
	readonly rollback: readonly ReadyStep[];
	readonly site: Environment;
	/** The keys written to its `syncKeysTo` before `deploy`, or null without one. */
	readonly sync: DeploySync | null;
	readonly verify: readonly ReadyStep[];
}

/** A deployed environment, and what its deploy steps kept for the steps after them. */
interface LiveEnvironment extends ReadyEnvironment {
	readonly saved: Saved;
}

type ReportFailure = (failedAt: Environment, reason: string) => Promise<void>;

/**
 * Deploys each environment in order and records it; a failed command reports
 * and stops, a failed record only warns. Resolves to what went live.
 */
async function shipSites(
	context: Context,
	options: {
		readonly failed: ReportFailure;
		readonly head: string;
		readonly ready: readonly ReadyEnvironment[];
		readonly site: Environment;
	},
): Promise<readonly LiveEnvironment[]> {
	const { failed, head, ready, site } = options;
	return inOrder(ready, async (each) => {
		const untouched = each.site === site ? '' : ` ${site.name} wasn't changed.`;
		if (each.sync !== null) {
			try {
				await syncForDeploy(context, each.sync);
			} catch (error) {
				const reason = `writing its keys to ${each.sync.target.name} failed: ${errorText(error)}`;
				await failed(each.site, reason);
				throw new CommandError(`${each.site.name} wasn't deployed: ${reason}${untouched}`, { cause: error });
			}
		}

		const { failed: step, saved } = await runSteps(context, each.name, each.deploy);
		if (step !== null) {
			await failed(each.site, `${howItEnded(step)}.`);
			throw new CommandError(`${howItEnded(step)}. ${each.site.name} may be half deployed; check it.${untouched}`);
		}

		// It is live now: a tag origin refuses must not stop the rest of the deploy.
		try {
			await recordDeploy(context, each.name, each.site, head);
		} catch (error) {
			context.error(
				`!! ${each.site.name} is live, but its deploy wasn't recorded: ${errorText(error).trim()}\nRecord it once origin takes the tag: owvy-ship record ${each.name} ${head}`,
			);
		}

		return { ...each, saved };
	});
}

/**
 * Records that `each` is back on the version before: its commit gets a newer
 * deploy tag, so `pending` lists what was rolled back as waiting again.
 */
async function recordRollback(context: Context, { name, site }: ReadyEnvironment, head: string): Promise<void> {
	try {
		const tags = await fetchDeployTags(context.git, name);
		const current = latestDeployTag(tags, name);
		// A deploy that could not be tagged was never recorded, so there is nothing to correct.
		if (current === null || (await context.git('rev-parse', `${current}^0`)) !== head) {
			return;
		}

		const previous = latestDeployTag(
			tags.filter((tag) => tag < current),
			name,
		);
		if (previous === null) {
			throw new Error('no deploy before it is recorded.');
		}

		const commit = await context.git('rev-parse', `${previous}^0`);
		await recordDeploy(context, name, site, commit, instantAfter(current, context.now()));
	} catch (error) {
		context.error(
			`!! ${site.name} was rolled back, but that isn't recorded: ${errorText(error).trim()}\nRecord the commit that is live now: owvy-ship record ${name} <commit>`,
		);
	}
}

/** What checking a live environment found: a problem in words, and whether someone stopped the check. */
interface Verdict {
	readonly problem: null | string;
	readonly stopped: boolean;
}

/**
 * Runs one live environment's `afterDeploy` and, when that fails, its
 * `rollback`. A check that a
 * person or a cancelled job stopped says nothing about the site, so it never
 * rolls back.
 */
async function verifySite(
	context: Context,
	each: LiveEnvironment,
	options: { readonly failed: ReportFailure; readonly head: string },
): Promise<Verdict> {
	const { failed, head } = options;
	const { rollback, saved, site } = each;
	const { failed: step } = await runSteps(context, `${each.name} after deploy`, each.verify, saved);
	if (step === null) {
		return { problem: null, stopped: false };
	}

	const hint = site.rollbackHint === null ? '' : ` To undo it: ${site.rollbackHint}`;
	if (rollback.length === 0 || wasStopped(step)) {
		await failed(site, `it is live, but \`${step.run}\` failed.`);
		return { problem: `!! ${site.name} is LIVE, but ${howItEnded(step)}.${hint}`, stopped: wasStopped(step) };
	}

	context.error(`!! ${howItEnded(step)}. Rolling ${site.name} back.`);
	const { failed: undo } = await runSteps(context, `${each.name} rollback`, rollback, saved);
	if (undo !== null) {
		await failed(site, `it is live, \`${step.run}\` failed, and so did rolling it back (\`${undo.run}\`).`);
		return {
			problem: `!! ${site.name} may still be LIVE with the new version: ${howItEnded(step)}, and rolling it back failed too: ${howItEnded(undo)}.${hint}`,
			stopped: wasStopped(undo),
		};
	}

	await recordRollback(context, each, head);
	await failed(site, `\`${step.run}\` failed once it was live, so it was rolled back.`);
	return {
		problem: `${site.name} was rolled back to the version before, because ${howItEnded(step)}.`,
		stopped: false,
	};
}

/**
 * Checks every live environment, also after one failed: each may need its own
 * rollback. Throws what went wrong. One stopped by hand stops the rest.
 */
async function verifySites(
	context: Context,
	live: readonly LiveEnvironment[],
	options: { readonly failed: ReportFailure; readonly head: string },
): Promise<void> {
	const check = async (index: number, found: readonly string[]): Promise<readonly string[]> => {
		const each = live[index];
		if (each === undefined) {
			return found;
		}

		const { problem, stopped } = await verifySite(context, each, options);
		const all = problem === null ? found : [...found, problem];
		return stopped ? all : check(index + 1, all);
	};

	const problems = await check(0, []);
	if (problems.length > 0) {
		throw new CommandError(problems.join('\n'));
	}
}

/** Prints what this deploy ships: what merged since the last one, the watched files and the actions needed. */
async function printPending(context: Context, config: ShipConfig, key: string, site: Environment): Promise<void> {
	const since = await readSinceLastDeploy(context.git, config, { head: 'HEAD', site: key });
	context.print(formatPendingReport(since, site.name, await shippedActions(context, config, since)));
}

/** `deploy --dry-run`: prints the plan. It fetches origin to check the checkout, but runs no command, reads no secret and deploys nothing. */
async function dryRun(
	context: Context,
	config: ShipConfig,
	options: {
		readonly beforeDeploySkipped: boolean;
		readonly chain: Chain;
		readonly key: string;
		readonly site: Environment;
	},
): Promise<void> {
	const { beforeDeploySkipped, chain, key, site } = options;
	const commands = chainCommands(chain);
	const vercelIgnore = await vercelIgnoreProblem(context.rootDirectory, commands);
	const problems = [
		...(await checkoutProblems(context, config, chain)),
		...(vercelIgnore === null ? [] : [vercelIgnore]),
	];
	const slack = site.notify ? config.notify.slack : null;
	await printPending(context, config, key, site);
	const beforeDeploy = beforeDeploySteps(chain);
	context.print(
		`\n${formatDeployPlan({
			beforeDeploy,
			beforeDeploySkipped,
			chain,
			checks: envChecks(chain),
			key,
			postsTo: slack === null ? null : channelName(config),
			problems,
			signIns: signInChecks(commands),
			slackToken: slack === null ? null : describeToken(slack.token),
		})}`,
	);
}

/**
 * `deploy <env> [--yes | --confirm <env>] [--dry-run] [--skip-before-deploy]`: on a clean, pushed default
 * branch, makes the automatic checks and reads every secret, asks, runs `beforeDeploy`, then
 * deploys the environment's `dependsOn` and the environment itself (each
 * recorded as a deploy tag), runs `afterDeploy` and posts what shipped.
 * Everything that needs a person (sign-ins, secrets, the question) comes
 * before the long checks, and nothing changes before they pass. A failure
 * posts one line saying so. Slack never fails a deploy: its errors only warn.
 */
export async function deploy(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional, values } = parseArguments(commandArguments, {
		switches: ['--yes', '--dry-run', '--skip-before-deploy'],
		values: ['--confirm'],
	});
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const chain = deployChain(config, key, site);
	const beforeDeploySkipped = flags.has('--skip-before-deploy');
	if (flags.has('--dry-run')) {
		await dryRun(context, config, { beforeDeploySkipped, chain, key, site });
		return;
	}

	const problems = await checkoutProblems(context, config, chain);
	if (problems.length > 0) {
		throw new CommandError(problems.join('\n'));
	}

	await printPending(context, config, key, site);
	const head = await context.git('rev-parse', 'HEAD');
	const prepared = await automaticChecks(context, config, chain);
	const before = beforeDeploySteps(chain);
	const checks = beforeDeploySkipped
		? []
		: (
				await inOrder(before, async (each) =>
					(await readySteps([each.step], stepReaders(context, prepared.get(each.environment)))).map((step) => ({
						...step,
						shown: shownStep(each),
					})),
				)
			).flat();
	const ready = await inOrder(chain, async ([name, each]): Promise<ReadyEnvironment> => {
		const read = stepReaders(context, prepared.get(name));
		return {
			deploy: await readySteps(each.deploy, read),
			name,
			rollback: await readySteps(each.rollback, read),
			site: each,
			sync: prepared.get(name)?.sync ?? null,
			verify: await readySteps(each.afterDeploy, read),
		};
	});

	const slack = await readySlack(context, config, site);
	const hash = await context.git('log', '-1', '--format=%h');
	const names = chain.map(([, each]) => each.name).join(', then ');
	await confirmDeploy(context, {
		chain,
		flags,
		key,
		summary: deploySummary({
			branch: await context.git('branch', '--show-current'),
			commit: `${hash} ${await context.git('log', '-1', '--format=%s')}`,
			names,
			skipped: beforeDeploySkipped ? before.map((each) => shownStep(each)) : [],
		}),
		typed: values.get('--confirm'),
	});
	await runBefore(context, 'Before deploy', checks);
	await requireSameCheckout(context, head);

	const failed = async (failedAt: Environment, reason: string): Promise<void> =>
		postFailure(context, slack, { config, failedAt: failedAt.name, reason, site });
	const live = await shipSites(context, { failed, head, ready, site });
	await verifySites(context, live, { failed, head });
	if (slack !== null) {
		try {
			const post = await lastDeployPost(context, config, key, site);
			await context.waitFor(`Posting to ${channelName(config)}`, async () => postRelease(slack, post));
			context.print(`Posted the release to ${channelName(config)}.`);
		} catch (error) {
			context.error(`!! ${site.name} is live, but the ${channelName(config)} post failed: ${errorText(error)}`);
		}
	}

	context.print(`\nDone: ${hash} is on ${names}.`);
}
