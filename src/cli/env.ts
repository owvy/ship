import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ShipConfig } from '../config.js';
import type { EnvValue, EnvVariable } from '../env/plugin.js';

import { dotenvText, planSync } from '../env/plan.js';
import { type EnvSettings, variablesFor } from '../env/settings.js';
import { parseArguments } from './arguments.js';
import { CommandError, type Context } from './context.js';

function envSettings(config: ShipConfig): EnvSettings {
	if (config.env === null) {
		throw new CommandError(
			'No ship.env in owvy.config.ts. Add a source (such as onePassword()) and the variables; see the @owvy/ship README.',
		);
	}

	return config.env;
}

function environmentArgument(positional: readonly string[], usage: string): string {
	const [environment] = positional;
	if (environment === undefined) {
		throw new CommandError(`Usage: owvy-ship ${usage}`);
	}

	return environment;
}

/** The values the source has, after printing what it lacks. Resolves to the values and whether a required one is missing. */
async function readValues(
	context: Context,
	settings: EnvSettings,
	environment: string,
): Promise<{ readonly missingRequired: boolean; readonly values: EnvValue[] }> {
	const variables = variablesFor(settings, environment);
	const found = await settings.source.read(context.plugins, environment, variables);
	const missing = variables.filter(({ key }) => (found.get(key) ?? '') === '');
	printList(
		context,
		`Not in ${settings.source.name}:`,
		missing.map((variable) => {
			const where = settings.source.describe(environment, variable);
			return variable.required ? `${variable.key} REQUIRED (${where})` : `${variable.key} (${where})`;
		}),
	);
	const values = variables.flatMap((variable): EnvValue[] => {
		const value = found.get(variable.key);
		return value === undefined || value === '' ? [] : [{ value, variable }];
	});
	return { missingRequired: missing.some(({ required }) => required), values };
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
async function check(context: Context, settings: EnvSettings, environment: string): Promise<void> {
	const { missingRequired, values } = await readValues(context, settings, environment);
	if (missingRequired) {
		throw new CommandError(`\n${environment} is missing required values in ${settings.source.name} (above).`);
	}

	context.print(`\n${environment}: every required value is in ${settings.source.name} (${values.length} found).`);
}

/** `env sync <env> [--yes]`: creates and updates the target's variables from the source, after asking. */
async function sync(context: Context, settings: EnvSettings, environment: string, yes: boolean): Promise<void> {
	const { target } = settings;
	if (target === null) {
		throw new CommandError('No ship.env.target in owvy.config.ts to sync to, such as vercel({ ... }).');
	}

	const { values } = await readValues(context, settings, environment);
	const remote = await target.list(context.plugins, environment);
	const plan = planSync({
		ignore: settings.ignore,
		remote,
		values: new Map(values.map(({ value, variable }) => [variable.key, value])),
		variables: variablesFor(settings, environment),
	});
	printList(
		context,
		`Left alone (fix them in ${target.name}, then run again):`,
		plan.locked.map(({ key, reason }) => `${key}: ${reason}`),
	);
	printList(context, `In ${target.name} but not declared (never deleted):`, plan.undeclared);
	printList(context, `Create in ${target.name}:`, keys(plan.create));
	printList(context, `Update in ${target.name}:`, keys(plan.update));
	if (plan.create.length + plan.update.length === 0) {
		context.print('\nNothing to change.');
		return;
	}

	const question = `\nWrite ${plan.create.length + plan.update.length} variables to ${target.name} (${environment})?`;
	if (!yes && !(await context.confirm(question))) {
		throw new CommandError('Stopped. Nothing was changed.');
	}

	if (plan.create.length > 0) {
		await target.create(context.plugins, environment, plan.create);
		context.print(`Created ${plan.create.length}.`);
	}

	if (plan.update.length > 0) {
		await target.update(context.plugins, environment, plan.update);
		context.print(`Updated ${plan.update.length}.`);
	}

	context.print('Redeploy for the new values to take effect.');
}

/** `env pull <env> [--file .env.local] [--force]`: writes the source's values to a local file git ignores. */
async function pull(
	context: Context,
	settings: EnvSettings,
	options: { readonly environment: string; readonly file: string; readonly force: boolean },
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

	const { values } = await readValues(context, settings, options.environment);
	await writeFile(file, dotenvText(values), { mode: 0o600 });
	context.print(`\nWrote ${values.length} variables to ${options.file}.`);
}

/** `env check|sync|pull <env>`: environment variables from `ship.env.source`. */
export async function envCommand(context: Context, commandArguments: readonly string[]): Promise<void> {
	const [action = '', ...rest] = commandArguments;
	const { flags, positional, values } = parseArguments(rest, ['--file']);
	const settings = envSettings(await context.loadConfig());
	switch (action) {
		case 'check': {
			await check(context, settings, environmentArgument(positional, 'env check <env>'));
			break;
		}

		case 'pull': {
			const environment = environmentArgument(positional, 'env pull <env> [--file .env.local] [--force]');
			await pull(context, settings, {
				environment,
				file: values.get('--file') ?? '.env.local',
				force: flags.has('--force'),
			});
			break;
		}

		case 'sync': {
			await sync(context, settings, environmentArgument(positional, 'env sync <env> [--yes]'), flags.has('--yes'));
			break;
		}

		default: {
			throw new CommandError('Usage: owvy-ship env check|sync|pull <env>');
		}
	}
}
