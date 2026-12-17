import type { Context } from '../cli/context.js';
import type { Environment, ShipConfig } from '../config/config.js';

import { type PreparedEnvironment, prepareForDeploy } from '../keys/env.js';
import { CommandError } from '../lib/errors.js';
import { gitSaysYes } from '../lib/git.js';
import { inOrder } from '../lib/in-order.js';
import { signInChecks } from './sign-ins.js';
import { vercelIgnoreProblem } from './vercel-ignore.js';

/** The environments a deploy ships, in order, each with its key: its `dependsOn`, then itself. */
export type Chain = readonly (readonly [string, Environment])[];

/** The exit code a shell gives when it can't find the program. */
const commandNotFound = 127;

/**
 * Why the checkout can't be deployed: it must be clean and, unless every
 * environment of `chain` has `anyBranch`, the default branch matching origin.
 * Where those that don't have `upToDateBranch`, any commit with everything on
 * origin's default branch will do, so a deploy never takes merged work back.
 */
export async function checkoutProblems(context: Context, config: ShipConfig, chain: Chain): Promise<string[]> {
	const clean = (await context.git('status', '--porcelain')) === '';
	const cleanProblems = clean ? [] : ['Commit or stash your changes first.'];
	const pinned = chain.filter(([, each]) => !each.anyBranch);
	if (pinned.length === 0) {
		return cleanProblems;
	}

	const main = config.defaultBranch;
	await context.git('fetch', '--quiet', 'origin', main);
	if (pinned.every(([, each]) => each.upToDateBranch)) {
		const upToDate = await gitSaysYes(context.git, 'merge-base', '--is-ancestor', `origin/${main}`, 'HEAD');
		return [
			...cleanProblems,
			...(upToDate ? [] : [`This commit doesn't have everything on origin/${main}: merge or rebase onto it first.`]),
		];
	}

	const branch = await context.git('rev-parse', '--abbrev-ref', 'HEAD');
	const matches = (await context.git('rev-parse', 'HEAD')) === (await context.git('rev-parse', `origin/${main}`));
	return [
		...(branch === main ? [] : [`Switch to ${main} first.`]),
		...cleanProblems,
		...(matches ? [] : [`${main} doesn't match origin/${main}: pull or push first.`]),
	];
}

/** Every shell command a deploy of `chain` runs: each command step, and what each code step says it runs. */
export const chainCommands = (chain: Chain): string[] =>
	chain.flatMap(([, each]) =>
		[...each.beforeDeploy, ...each.deploy, ...each.afterDeploy].flatMap(({ commands }) => commands),
	);

/** The key checks a deploy of `chain` makes: one for each environment with keys. */
export const envChecks = (chain: Chain): string[] =>
	chain.flatMap(([key, { keys, syncKeysOnDeploy, syncKeysTo }]) => {
		if (keys === null) {
			return [];
		}

		const sync =
			syncKeysTo === null || syncKeysOnDeploy === 'never' ? '' : `, and list what changes in ${syncKeysTo.name}`;
		return `check every required key of ${key} in ${keys.source.describe(keys.place)}${sync}`;
	});

/**
 * The checks every deploy gets without asking, from the commands it will
 * run: `.vercelignore` keeps out what `.gitignore` does, each CLI the
 * commands call is signed in, so an expired sign-in fails now, not after
 * the long checks, and each environment's keys have every required value.
 * Returns, by environment, what was read from its keys: what to write to
 * its `syncKeysTo` before its deploy commands, and the values its steps
 * read, read now so nothing needs you later.
 */
export async function automaticChecks(
	context: Context,
	config: ShipConfig,
	chain: Chain,
): Promise<ReadonlyMap<string, PreparedEnvironment>> {
	const commands = chainCommands(chain);
	const problem = await vercelIgnoreProblem(context.rootDirectory, commands);
	if (problem !== null) {
		throw new CommandError(`Stopped before anything changed: ${problem}`);
	}

	await inOrder(signInChecks(commands), async (check) => {
		context.print(`\n==> Signed in to the ${check.tool}?`);
		const code = await context.runCommand(check.command);
		if (code === commandNotFound) {
			throw new CommandError(
				`Stopped before anything changed: the ${check.tool} isn't installed. Install it (${check.install}), then deploy again.`,
			);
		}

		if (code !== 0) {
			throw new CommandError(`Stopped before anything changed: the ${check.tool} isn't signed in. ${check.fix}`);
		}
	});
	const withKeys = chain.filter(([, each]) => each.keys !== null);
	return new Map(
		await inOrder(withKeys, async ([key]) => [key, await prepareForDeploy(context, config, key)] as const),
	);
}
