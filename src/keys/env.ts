import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from '../cli/context.js';
import type { EnvTarget, EnvValue, EnvVariable } from './plugin.js';

import { parseArguments } from '../cli/arguments.js';
import { type EnvironmentKeys, findEnvironment, type ShipConfig } from '../config/config.js';
import { CommandError } from '../lib/errors.js';
import { gitSaysYes } from '../lib/git.js';
import { errorText, plural } from '../lib/text.js';
import { dotenvText } from './dotenv.js';
import { variablesFor } from './keys.js';
import { planSync, type SyncPlan } from './sync.js';

/** The environment named in `positional`, which must have keys. */
function pickEnv(config: ShipConfig, positional: readonly string[], usage: string): EnvContext {
	const [key] = positional;
	if (key === undefined) {
		throw new CommandError(`Usage: owvy-ship ${usage}`);
	}

	const environment = findEnvironment(config, key);
	if (environment.keys === null) {
		throw new CommandError(
			`${key} has no keys. Set environments.${key}.keys in ship.config.ts, such as keys.Live from onePasswordKeys({ ... }).`,
		);
	}

	return { key, keys: environment.keys, target: environment.syncKeysTo };
}

interface EnvContext {
	readonly key: string;
	readonly keys: EnvironmentKeys;
	readonly target: EnvTarget | null;
}

/** Where the environment's values come from, for messages: `op://Acme/Live`. */
const describe = (env: EnvContext): string => env.keys.source.describe(env.keys.place);

/** The environment's variables and values, after printing the declared ones the source lacks. */
async function readValues(
	context: Context,
	env: EnvContext,
): Promise<{ readonly missingRequired: boolean; readonly values: EnvValue[]; readonly variables: EnvVariable[] }> {
	const found = await context.waitFor(`Reading ${describe(env)}`, async () =>
		env.keys.source.read(context.plugins, env.keys.place),
	);
	const variables = variablesFor(env.keys.keys, env.keys.place);
	const missing = variables.filter(({ key }) => (found.get(key) ?? '') === '');
	printList(
		context,
		`Missing in ${describe(env)}, required (add them before deploying):`,
		missing.filter(({ required }) => required).map(withNote),
	);
	printList(
		context,
		`Not set in ${describe(env)}, optional (fine to leave out):`,
		missing.filter(({ required }) => !required).map(withNote),
	);
	const values = variables.flatMap((variable): EnvValue[] => {
		const value = found.get(variable.key);
		return value === undefined || value === '' ? [] : [{ value, variable }];
	});
	for (const { value } of values) {
		context.mask(value);
	}
	return { missingRequired: missing.some(({ required }) => required), values, variables };
}

/** The longest note shown beside a key; the whole note stays in the config. */
const noteLength = 100;

/** `KEY: the first sentence of its note`, on one line, so a list says what each key is for. */
function withNote({ key, note }: EnvVariable): string {
	if (note === null) {
		return key;
	}

	const [line = ''] = note.trim().split(/\r?\n/u, 1);
	// A sentence ends at a stop followed by a space, so "v1.2" doesn't end one.
	const sentence = /^.*?[.!?](?=\s)/u.exec(line)?.[0] ?? line;
	const short = sentence.length > noteLength ? `${sentence.slice(0, noteLength - 1).trimEnd()}…` : sentence;
	return `${key}: ${short}`;
}

const keyNames = (entries: readonly { readonly variable: EnvVariable }[]): string[] =>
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
		throw new CommandError(`\n${env.key} is missing required keys in ${describe(env)} (above).`);
	}

	context.print(`\n${env.key}: every required key is in ${describe(env)} (${values.length} found).`);
}

/**
 * What `env sync` would write to `target` from what `readValues` found,
 * after printing it. With `editedAt` (deploy), keys the target got after
 * they last changed in the source are left out.
 */
async function planWrites(
	context: Context,
	env: EnvContext,
	target: EnvTarget,
	read: { readonly values: readonly EnvValue[]; readonly variables: readonly EnvVariable[] },
	editedAt?: ReadonlyMap<string, Date>,
): Promise<SyncPlan> {
	// `copy: false` keys stay out of the target, and aren't listed as unknown there.
	const keptOut = new Set(env.keys.keys.filter(({ copy }) => !copy).map(({ key }) => key));
	const plan = planSync({
		editedAt,
		ignore: [...(target.ignore ?? []), ...keptOut],
		remote: await context.waitFor(`Reading what ${target.name} holds`, async () => target.list(context.plugins)),
		values: new Map(read.values.map(({ value, variable }) => [variable.key, value])),
		variables: read.variables.filter(({ key }) => !keptOut.has(key)),
	});
	printList(
		context,
		`Left alone (fix them in ${target.name}, then run again):`,
		plan.locked.map(({ key, reason }) => `${key}: ${reason}`),
	);
	printList(context, `In ${target.name} but not among the keys (never deleted):`, plan.undeclared);
	printList(context, `Create in ${target.name}:`, keyNames(plan.create));
	const source = env.keys.source.name;
	printList(
		context,
		`Write again in ${target.name} (changed in ${source} since ${target.name} got them):`,
		plan.changed,
	);
	// Sensitive values can't be read back, so a key without dates to compare is written again.
	printList(
		context,
		`Write again in ${target.name} (its values can't be read back to compare):`,
		keyNames(plan.update).filter((key) => !plan.changed.includes(key)),
	);
	if (plan.unchanged.length > 0) {
		context.print(
			`\n${plural(plan.unchanged.length, 'key', 'keys')} unchanged in ${source} since ${target.name} got them. \`owvy-ship env sync ${env.key}\` writes every key again (or every deploy, with syncKeysOnDeploy: 'all').`,
		);
	}

	return plan;
}

/** Writes `plan` to `target`. */
async function writePlan(context: Context, target: EnvTarget, plan: SyncPlan): Promise<void> {
	if (plan.create.length > 0) {
		await context.waitFor(`Creating ${plan.create.length} in ${target.name}`, async () =>
			target.create(context.plugins, plan.create),
		);
		context.print(`Created ${plan.create.length}.`);
	}

	if (plan.update.length === 0) {
		return;
	}

	await context.waitFor(`Writing ${plan.update.length} to ${target.name}`, async () =>
		target.update(context.plugins, plan.update),
	);
	context.print(`Wrote ${plan.update.length} again.`);
}

/** The keys `deploy` writes to an environment's `syncKeysTo` right before its deploy commands. */
export interface DeploySync {
	readonly key: string;
	readonly plan: SyncPlan;
	readonly target: EnvTarget;
}

/** What `deploy` read from an environment's keys before anything changed. */
export interface PreparedEnvironment {
	/** Where the values came from, for messages. */
	readonly source: string;
	/** What to write to its `syncKeysTo`, or null without one. */
	readonly sync: DeploySync | null;
	/** Every key's value, for steps that read keys. */
	readonly values: ReadonlyMap<string, string>;
}

/** Every key's value of the environment `key`, for steps that read keys, without planning a sync. */
export async function readForSteps(context: Context, config: ShipConfig, key: string): Promise<PreparedEnvironment> {
	const env = pickEnv(config, [key], '');
	const { values } = await readValues(context, env);
	return {
		source: describe(env),
		sync: null,
		values: new Map(values.map(({ value, variable }) => [variable.key, value])),
	};
}

/**
 * What `deploy` does for each environment it ships that has keys, before
 * anything changes: the same as `env check`, so a missing required key (or
 * a locked 1Password) stops it now, and with `syncKeysTo`, what the sync
 * will write, so every value is read in the first seconds. Returns what it
 * read, for that sync and for steps that read keys.
 */
export async function prepareForDeploy(
	context: Context,
	config: ShipConfig,
	key: string,
): Promise<PreparedEnvironment> {
	const env = pickEnv(config, [key], 'env check <env>');
	context.print(`\n==> Every required key of ${key} in ${describe(env)}?`);
	const read = await beforeAnythingChanges(readValues(context, env));
	if (read.missingRequired) {
		throw new CommandError(
			`Stopped before anything changed: ${key} is missing required keys in ${describe(env)} (above). Add them, or run \`owvy-ship env check ${key}\` to see the list again.`,
		);
	}

	const prepared = {
		source: describe(env),
		values: new Map(read.values.map(({ value, variable }) => [variable.key, value])),
	};
	const { target } = env;
	const { syncKeysOnDeploy } = findEnvironment(config, key);
	if (target === null || syncKeysOnDeploy === 'never') {
		const later =
			target === null
				? ''
				: ` Its keys aren't written to ${target.name} on deploy: \`owvy-ship env sync ${key}\` does that.`;
		context.print(`${key}: every required key is in ${describe(env)}.${later}`);
		return { ...prepared, sync: null };
	}

	// When each key last changed in the source, so deploy doesn't write the ones the target already has.
	// With syncKeysOnDeploy: 'all', every key is written, as `env sync` does.
	const { editedAt } = env.keys.source;
	const edited =
		editedAt === undefined || syncKeysOnDeploy === 'all'
			? undefined
			: await beforeAnythingChanges(
					context.waitFor(`Reading when ${describe(env)} changed`, async () =>
						editedAt(context.plugins, env.keys.place),
					),
				);
	return {
		...prepared,
		sync: { key, plan: await beforeAnythingChanges(planWrites(context, env, target, read, edited)), target },
	};
}

/** `work`, with a failure said to have stopped the deploy before anything changed. */
async function beforeAnythingChanges<Result>(work: Promise<Result>): Promise<Result> {
	try {
		return await work;
	} catch (error) {
		throw new CommandError(`Stopped before anything changed: ${errorText(error)}`, { cause: error });
	}
}

/** Writes what `prepareForDeploy` planned. */
export async function syncForDeploy(context: Context, planned: DeploySync): Promise<void> {
	context.print(`\n==> Keys of ${planned.key} to ${planned.target.name}`);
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
			`${env.key} has nowhere to sync to. Set environments.${env.key}.syncKeysTo in ship.config.ts, such as vercel({ environment }).`,
		);
	}

	const plan = await planWrites(context, env, target, await readValues(context, env));
	if (plan.create.length + plan.update.length === 0) {
		context.print('\nNothing to change.');
		return;
	}

	const question = `\nWrite ${plan.create.length + plan.update.length} keys to ${target.name} (${env.key})?`;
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

	if (!(await gitSaysYes(context.git, 'check-ignore', '--quiet', options.file))) {
		throw new CommandError(`${options.file} is not ignored by git. Add it to .gitignore first: it will hold secrets.`);
	}

	const { values } = await readValues(context, env);
	// A new file, readable only by you: a replaced one would keep its old
	// permissions, and a link would be written through.
	await rm(file, { force: true });
	await writeFile(file, dotenvText(values), { flag: 'wx', mode: 0o600 });
	context.print(`\nWrote ${values.length} keys to ${options.file}.`);
}

/** `env check|sync|pull <env>`: an environment's keys. */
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
