import type { Context } from '../cli/context.js';

import { shippedActions } from '../changelog/actions.js';
import { parseArguments } from '../cli/arguments.js';
import { type Environment, findEnvironment, pickEnvironment, type ShipConfig } from '../config/config.js';
import { type DeploySync, type PreparedEnvironment, syncForDeploy } from '../keys/env.js';
import { CommandError } from '../lib/errors.js';
import { inOrder } from '../lib/in-order.js';
import { errorText } from '../lib/text.js';
import { prepareReporting, releaseOf, type Reporting } from '../release/report.js';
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
} from './steps.js';
import { vercelIgnoreProblem } from './vercel-ignore.js';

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
export function stepReaders(context: Context, prepared: PreparedEnvironment | undefined): StepReaders {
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
export async function confirmDeploy(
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
	/** Its reporters, prepared for this deploy. */
	readonly reporting: Reporting;
	readonly site: Environment;
	/** The keys written to its `syncKeysTo` before `deploy`, or null without one. */
	readonly sync: DeploySync | null;
	readonly verify: readonly ReadyStep[];
}

/** A deployed environment, and how its reporters hear what its `afterDeploy` finds. */
interface LiveEnvironment extends ReadyEnvironment {
	readonly outcome: Awaited<ReturnType<Reporting['started']>>;
	/** What its deploy steps kept with `saveAs`, for its `afterDeploy`. */
	readonly saved: Saved;
}

/**
 * Deploys each environment in order and records it; a failed command reports
 * and stops, a failed record only warns. When an environment fails, the one
 * asked for hears it too, if it is another.
 */
async function shipSites(
	context: Context,
	options: { readonly head: string; readonly ready: readonly ReadyEnvironment[]; readonly site: Environment },
): Promise<readonly LiveEnvironment[]> {
	const { head, ready, site } = options;
	const target = ready.filter((each) => each.site === site);
	return inOrder(ready, async (each) => {
		const outcome = await each.reporting.started();
		const untouched = each.site === site ? '' : ` ${site.name} wasn't changed.`;
		const fail = async (reason: string): Promise<void> => {
			const failure = { failedAt: each.site.name, live: false, reason };
			await outcome.failed(failure);
			// The environment asked for didn't start: it hears why it wasn't changed.
			await inOrder(
				target.filter((other) => other !== each),
				async ({ reporting }) => reporting.stopped(failure),
			);
		};
		if (each.sync !== null) {
			try {
				await syncForDeploy(context, each.sync);
			} catch (error) {
				const reason = `writing its keys to ${each.sync.target.name} failed: ${errorText(error)}`;
				await fail(reason);
				throw new CommandError(`${each.site.name} wasn't deployed: ${reason}${untouched}`, { cause: error });
			}
		}

		const { failed: step, saved } = await runSteps(context, each.name, each.deploy);
		if (step !== null) {
			await fail(`${howItEnded(step)}.`);
			throw new CommandError(`${howItEnded(step)}. ${each.site.name} may be half deployed; check it.${untouched}`);
		}

		// It is live now: a tag origin refuses must not stop the rest of the deploy.
		try {
			await recordDeploy(context, each.name, each.site, head, saved);
		} catch (error) {
			context.error(
				`!! ${each.site.name} is live, but its deploy wasn't recorded: ${errorText(error).trim()}\nRecord it once origin takes the tag: owvy-ship record ${each.name} ${head}`,
			);
		}

		await outcome.live();
		return { ...each, outcome, saved };
	});
}

/** Runs each environment's `afterDeploy`; a failure can't undo the deploy, so it says so loudly with `rollbackHint`. */
async function verifySites(context: Context, live: readonly LiveEnvironment[]): Promise<void> {
	for (const each of live) {
		const { failed: step } = await runSteps(context, `${each.name} after deploy`, each.verify, each.saved);
		if (step !== null) {
			await each.outcome.failed({ failedAt: each.site.name, live: true, reason: `${howItEnded(step)}.` });
			const undo = each.site.rollbackHint === null ? '' : ` To undo it: ${each.site.rollbackHint}`;
			throw new CommandError(`!! ${each.site.name} is LIVE, but ${howItEnded(step)}.${undo}`);
		}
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
	await printPending(context, config, key, site);
	const beforeDeploy = beforeDeploySteps(chain);
	context.print(
		`\n${formatDeployPlan({
			beforeDeploy,
			beforeDeploySkipped,
			chain,
			checks: envChecks(chain),
			key,
			problems,
			signIns: signInChecks(commands),
		})}`,
	);
}

/**
 * `deploy <env> [--yes | --confirm <env>] [--dry-run] [--skip-before-deploy]`: on a clean, pushed default
 * branch, makes the automatic checks and reads every secret, asks, runs `beforeDeploy`, then
 * deploys the environment's `dependsOn` and the environment itself (each
 * recorded as a deploy tag), runs `afterDeploy` and tells each environment's
 * reporters what shipped. Everything that needs a person (sign-ins, secrets,
 * the question) comes before the long checks, and nothing changes before
 * they pass. Reporters hear how it goes, failures too; they never fail a
 * deploy: their errors only warn.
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
	// Reporters read their tokens here, before the question, like every other secret.
	const ready = await inOrder(chain, async ([name, each]): Promise<ReadyEnvironment> => {
		const read = stepReaders(context, prepared.get(name));
		return {
			deploy: await readySteps(each.deploy, read),
			name,
			reporting: await prepareReporting(context, config, { commit: head, key: name, site: each }),
			site: each,
			sync: prepared.get(name)?.sync ?? null,
			verify: await readySteps(each.afterDeploy, read),
		};
	});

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

	const live = await shipSites(context, { head, ready, site });
	await verifySites(context, live);
	for (const each of ready) {
		const release = await releaseOf(context, config, { commit: head, key: each.name, site: each.site });
		if (release !== null) {
			await each.reporting.shipped(release);
		}
	}

	context.print(`\nDone: ${hash} is on ${names}.`);
}
