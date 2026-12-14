import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { EnvSource, EnvTarget, EnvValue, EnvVariable } from '../env/plugin.js';

import { errorText, findEnvironment, type ShipConfig } from '../config.js';
import { dotenvText, planSync, type SyncPlan } from '../env/plan.js';
import { type DeclaredVariable, variablesFor } from '../env/settings.js';
import { parseArguments } from './arguments.js';
import { CommandError, type Context } from './context.js';

/** The environment named in `positional`, which must have an `envFrom` source. */
function pickEnv(config: ShipConfig, positional: readonly string[], usage: string): EnvContext {
	const [key] = positional;
	if (key === undefined) {
		throw new CommandError(`Usage: owvy-ship ${usage}`);
	}

	const environment = findEnvironment(config, key);
	if (environment.envFrom === null) {
		throw new CommandError(
			`${key} has no envFrom source. Set ship.environments.${key}.envFrom in owvy.config.ts, such as onePassword({ vault, item }).`,
		);
	}

	return { declared: config.envVariables, key, source: environment.envFrom, target: environment.envTo };
}

interface EnvContext {
	readonly declared: readonly DeclaredVariable[];
	readonly key: string;
	readonly source: EnvSource;
	readonly target: EnvTarget | null;
}

/** The environment's variables and values, after printing the declared ones the source lacks. */
async function readValues(
	context: Context,
	env: EnvContext,
): Promise<{ readonly missingRequired: boolean; readonly values: EnvValue[]; readonly variables: EnvVariable[] }> {
	const found = await env.source.read(context.plugins);
	const variables = variablesFor(env.declared, env.key, found.keys());
	const missing = variables.filter(({ key }) => (found.get(key) ?? '') === '');
	printList(
		context,
		`Not in ${env.source.describe()}:`,
		missing.map(({ key, required }) => (required ? `${key} REQUIRED` : key)),
	);
	const values = variables.flatMap((variable): EnvValue[] => {
		const value = found.get(variable.key);
		return value === undefined || value === '' ? [] : [{ value, variable }];
	});
	return { missingRequired: missing.some(({ required }) => required), values, variables };
}

const keys = (entries: readonly { readonly variable: EnvVariable }[]): string[] =>
	entries.map(({ variable }) => variable.key);

function printList(context: Context, title: string, lines: readonly string[]): void {
	if (lines.length === 0) {
		return;
	}

	const indented = lines.map((line) => `  ${line}`).join('\n');
	context.print(`\n${title}\n${indented}`);
}

/** `env check <env>`: fails when the source lacks a required value. Changes nothing. */
async function check(context: Context, env: EnvContext): Promise<void> {
	const { missingRequired, values } = await readValues(context, env);
	if (missingRequired) {
		throw new CommandError(`\n${env.key} is missing required values in ${env.source.name} (above).`);
	}

	context.print(`\n${env.key}: every required value is in ${env.source.name} (${values.length} found).`);
}

/** What `env sync` would write to `target` from what `readValues` found, after printing it. */
async function planWrites(
	context: Context,
	env: EnvContext,
	target: EnvTarget,
	read: { readonly values: readonly EnvValue[]; readonly variables: readonly EnvVariable[] },
): Promise<SyncPlan> {
	// `sync: false` variables stay out of the target, and aren't listed as unknown there.
	const keptOut = new Set(env.declared.filter(({ sync }) => !sync).map(({ key }) => key));
	const synced = read.values.filter(({ variable }) => !keptOut.has(variable.key));
	const plan = planSync({
		ignore: [...(target.ignore ?? []), ...keptOut],
		remote: await target.list(context.plugins),
		values: new Map(synced.map(({ value, variable }) => [variable.key, value])),
		variables: read.variables.filter(({ key }) => !keptOut.has(key)),
	});
	printList(
		context,
		`Left alone (fix them in ${target.name}, then run again):`,
		plan.locked.map(({ key, reason }) => `${key}: ${reason}`),
	);
	printList(context, `In ${target.name} but not in ${env.source.name} (never deleted):`, plan.undeclared);
	printList(context, `Create in ${target.name}:`, keys(plan.create));
	printList(context, `Update in ${target.name}:`, keys(plan.update));
	return plan;
}

/** Writes `plan` to `target`. */
async function writePlan(context: Context, target: EnvTarget, plan: SyncPlan): Promise<void> {
	if (plan.create.length > 0) {
		await target.create(context.plugins, plan.create);
		context.print(`Created ${plan.create.length}.`);
	}

	if (plan.update.length === 0) {
		return;
	}

	await target.update(context.plugins, plan.update);
	context.print(`Updated ${plan.update.length}.`);
}

/** The variables `deploy` writes to an environment's `envTo` right before its deploy commands. */
export interface DeploySync {
	readonly key: string;
	readonly plan: SyncPlan;
	readonly target: EnvTarget;
}

/** What `deploy` read from an environment's `envFrom` source before anything changed. */
export interface PreparedEnvironment {
	/** Where the values came from, for messages. */
	readonly source: string;
	/** What to write to its `envTo`, or null without one. */
	readonly sync: DeploySync | null;
	/** Every value the source holds, for steps' `envFrom:` values. */
	readonly values: ReadonlyMap<string, string>;
}

/**
 * What `deploy` does for each environment it ships that has an `envFrom`
 * source, before anything changes: the same as `env check`, so a missing
 * required value (or a locked 1Password) stops it now, and with `envTo`,
 * what the sync will write, so every value is read in the first seconds.
 * Returns what it read, for that sync and for steps' `envFrom:` values.
 */
export async function prepareForDeploy(
	context: Context,
	config: ShipConfig,
	key: string,
): Promise<PreparedEnvironment> {
	const env = pickEnv(config, [key], 'env check <env>');
	context.print(`\n==> Every required variable of ${key} in ${env.source.describe()}?`);
	let read: Awaited<ReturnType<typeof readValues>>;
	try {
		read = await readValues(context, env);
	} catch (error) {
		throw new CommandError(`Stopped before anything changed: ${errorText(error)}`, { cause: error });
	}

	if (read.missingRequired) {
		throw new CommandError(
			`Stopped before anything changed: ${key} is missing required values in ${env.source.name} (above). Add them, or run \`owvy-ship env check ${key}\` to see the list again.`,
		);
	}

	const prepared = {
		source: env.source.describe(),
		values: new Map(read.values.map(({ value, variable }) => [variable.key, value])),
	};
	const { target } = env;
	if (target === null) {
		context.print(`${key}: every required value is in ${env.source.name}.`);
		return { ...prepared, sync: null };
	}

	try {
		return { ...prepared, sync: { key, plan: await planWrites(context, env, target, read), target } };
	} catch (error) {
		throw new CommandError(`Stopped before anything changed: ${errorText(error)}`, { cause: error });
	}
}

/** Writes what `prepareForDeploy` planned. */
export async function syncForDeploy(context: Context, planned: DeploySync): Promise<void> {
	context.print(`\n==> Variables of ${planned.key} to ${planned.target.name}`);
	if (planned.plan.create.length + planned.plan.update.length === 0) {
		context.print('Nothing to change.');
		return;
	}

	await writePlan(context, planned.target, planned.plan);
}

/** `env sync <env> [--yes]`: creates and updates the target's variables from the source, after asking. */
async function runSync(context: Context, env: EnvContext, yes: boolean): Promise<void> {
	const { target } = env;
	if (target === null) {
		throw new CommandError(
			`${env.key} has nowhere to sync to. Set ship.environments.${env.key}.envTo in owvy.config.ts, such as vercel({ environment }).`,
		);
	}

	const plan = await planWrites(context, env, target, await readValues(context, env));
	if (plan.create.length + plan.update.length === 0) {
		context.print('\nNothing to change.');
		return;
	}

	const question = `\nWrite ${plan.create.length + plan.update.length} variables to ${target.name} (${env.key})?`;
	if (!yes && !(await context.confirm(question))) {
		throw new CommandError('Stopped. Nothing was changed.');
	}

	await writePlan(context, target, plan);
	context.print('Redeploy for the new values to take effect.');
}

/** `env pull <env> [--file .env.local] [--force]`: writes the source's values to a local file git ignores. */
async function pull(
	context: Context,
	env: EnvContext,
	options: { readonly file: string; readonly force: boolean },
): Promise<void> {
	const file = path.resolve(context.rootDirectory, options.file);
	if (existsSync(file) && !options.force) {
		throw new CommandError(`${options.file} already exists. Pass --force to replace it.`);
	}

	try {
		await context.git('check-ignore', '--quiet', options.file);
	} catch {
		throw new CommandError(`${options.file} is not ignored by git. Add it to .gitignore first: it will hold secrets.`);
	}

	const { values } = await readValues(context, env);
	// A new file, readable only by you: a replaced one would keep its old
	// permissions, and a link would be written through.
	await rm(file, { force: true });
	await writeFile(file, dotenvText(values), { flag: 'wx', mode: 0o600 });
	context.print(`\nWrote ${values.length} variables to ${options.file}.`);
}

/** `env check|sync|pull <env>`: an environment's variables from its `envFrom` source. */
export async function envCommand(context: Context, commandArguments: readonly string[]): Promise<void> {
	const [action = '', ...rest] = commandArguments;
	switch (action) {
		case 'check': {
			const { positional } = parseArguments(rest);
			await check(context, pickEnv(await context.loadConfig(), positional, 'env check <env>'));
			break;
		}

		case 'pull': {
			const { flags, positional, values } = parseArguments(rest, { switches: ['--force'], values: ['--file'] });
			const env = pickEnv(await context.loadConfig(), positional, 'env pull <env> [--file .env.local] [--force]');
			await pull(context, env, { file: values.get('--file') ?? '.env.local', force: flags.has('--force') });
			break;
		}

		case 'sync': {
			const { flags, positional } = parseArguments(rest, { switches: ['--yes'] });
			await runSync(
				context,
				pickEnv(await context.loadConfig(), positional, 'env sync <env> [--yes]'),
				flags.has('--yes'),
			);
			break;
		}

		default: {
			throw new CommandError('Usage: owvy-ship env check|sync|pull <env>');
		}
	}
}
