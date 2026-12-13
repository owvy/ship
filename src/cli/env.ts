import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { EnvSource, EnvTarget, EnvValue, EnvVariable } from '../env/plugin.js';

import { errorText, findEnvironment, type ShipConfig } from '../config.js';
import { dotenvText, planSync } from '../env/plan.js';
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

/**
 * What `deploy` runs for each environment it ships that has an `envFrom`
 * source: the same as `env check`, so a required value that's missing (or a
 * locked 1Password) stops the deploy before anything changes.
 */
export async function checkBeforeDeploy(context: Context, config: ShipConfig, key: string): Promise<void> {
	const env = pickEnv(config, [key], 'env check <env>');
	context.print(`\n==> Every required variable of ${key} in ${env.source.describe()}?`);
	try {
		await check(context, env);
	} catch (error) {
		throw new CommandError(
			`Stopped before anything changed: ${errorText(error).trim()} Add them, or run \`owvy-ship env check ${key}\` to see the list again.`,
			{ cause: error },
		);
	}
}

/** `env sync <env> [--yes]`: creates and updates the target's variables from the source, after asking. */
async function sync(context: Context, env: EnvContext, yes: boolean): Promise<void> {
	const { target } = env;
	if (target === null) {
		throw new CommandError(
			`${env.key} has nowhere to sync to. Set ship.environments.${env.key}.envTo in owvy.config.ts, such as vercel({ environment }).`,
		);
	}

	const { values, variables } = await readValues(context, env);
	const remote = await target.list(context.plugins);
	const plan = planSync({
		ignore: target.ignore ?? [],
		remote,
		values: new Map(values.map(({ value, variable }) => [variable.key, value])),
		variables,
	});
	printList(
		context,
		`Left alone (fix them in ${target.name}, then run again):`,
		plan.locked.map(({ key, reason }) => `${key}: ${reason}`),
	);
	printList(context, `In ${target.name} but not in ${env.source.name} (never deleted):`, plan.undeclared);
	printList(context, `Create in ${target.name}:`, keys(plan.create));
	printList(context, `Update in ${target.name}:`, keys(plan.update));
	if (plan.create.length + plan.update.length === 0) {
		context.print('\nNothing to change.');
		return;
	}

	const question = `\nWrite ${plan.create.length + plan.update.length} variables to ${target.name} (${env.key})?`;
	if (!yes && !(await context.confirm(question))) {
		throw new CommandError('Stopped. Nothing was changed.');
	}

	if (plan.create.length > 0) {
		await target.create(context.plugins, plan.create);
		context.print(`Created ${plan.create.length}.`);
	}

	if (plan.update.length > 0) {
		await target.update(context.plugins, plan.update);
		context.print(`Updated ${plan.update.length}.`);
	}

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
			await sync(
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
