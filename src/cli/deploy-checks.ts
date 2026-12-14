import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Environment, ShipConfig } from '../config.js';

import { missingVercelIgnores, signInChecks } from '../sign-ins.js';
import { CommandError, type Context } from './context.js';
import { type PreparedEnvironment, prepareForDeploy } from './env.js';

/** The exit code a shell gives when it can't find the program. */
const commandNotFound = 127;

/** Why the checkout can't be deployed: it must be a clean main branch that matches origin. */
export async function checkoutProblems(context: Context, config: ShipConfig): Promise<string[]> {
	const main = config.defaultBranch;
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

/** Every command a deploy of `chain` runs. */
export const chainCommands = (chain: readonly (readonly [string, Environment])[]): string[] =>
	chain.flatMap(([, each]) => [...each.beforeDeploy, ...each.deploy, ...each.afterDeploy].map(({ run }) => run));

/** A file's text, or null when there is none. */
const readIfThere = async (file: string): Promise<string | null> => (existsSync(file) ? readFile(file, 'utf8') : null);

/** Why `vercel deploy` would upload what git ignores, or null when `.vercelignore` covers it. */
export async function vercelIgnoreProblem(context: Context, commands: readonly string[]): Promise<string | null> {
	const missing = missingVercelIgnores(commands, {
		gitignore: await readIfThere(path.join(context.rootDirectory, '.gitignore')),
		vercelignore: await readIfThere(path.join(context.rootDirectory, '.vercelignore')),
	});
	return missing.length === 0
		? null
		: `\`vercel deploy\` uploads the folder from disk and doesn't read .gitignore. Add these to .vercelignore: ${missing.join(', ')}`;
}

/** The variable checks a deploy of `chain` makes: one for each environment with an `envFrom` source. */
export function envChecks(chain: readonly (readonly [string, Environment])[]): string[] {
	const checks: string[] = [];
	for (const [key, each] of chain) {
		if (each.envFrom === null) {
			continue;
		}

		const sync = each.envTo === null ? '' : `, and list what changes in ${each.envTo.name}`;
		checks.push(`check every required variable of ${key} in ${each.envFrom.describe()}${sync}`);
	}

	return checks;
}

/**
 * The checks every deploy gets without asking, from the commands it will
 * run: `.vercelignore` keeps out what `.gitignore` does, each CLI the
 * commands call is signed in, so an expired sign-in fails now, not after
 * the long checks, and each `envFrom` source has every required value.
 * Returns, by environment, what was read from its `envFrom` source: what
 * to write to its `envTo` before its deploy commands, and the values its
 * steps take with `envFrom:`, read now so nothing needs you later.
 */
export async function automaticChecks(
	context: Context,
	config: ShipConfig,
	chain: readonly (readonly [string, Environment])[],
): Promise<ReadonlyMap<string, PreparedEnvironment>> {
	const commands = chainCommands(chain);
	const problem = await vercelIgnoreProblem(context, commands);
	if (problem !== null) {
		throw new CommandError(`Stopped before anything changed: ${problem}`);
	}

	for (const check of signInChecks(commands)) {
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
	}

	const prepared = new Map<string, PreparedEnvironment>();
	for (const [key, each] of chain) {
		if (each.envFrom !== null) {
			prepared.set(key, await prepareForDeploy(context, config, key));
		}
	}

	return prepared;
}
