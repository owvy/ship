import type { EnvSource, EnvTarget, EnvVariable } from './plugin.js';

import { ConfigError, configFileName, isObject, type Json, optionalText, section } from '../config-values.js';

/** A variable as written under `ship.env.variables`; every key is optional. */
export interface VariableOptions {
	/** Why it exists or how to handle it; kept as the comment where the target has one. */
	readonly note?: string;
	/** Only these environments get it; all of them when left out. */
	readonly only?: readonly string[];
	/** `true`: every environment needs it; a list: only those do. */
	readonly required?: boolean | readonly string[];
	/** `false` for values that may be shown, such as public keys. Default `true`. */
	readonly secret?: boolean;
	/** The same value in every environment. */
	readonly shared?: boolean;
}

/** `ship.env` as written in `owvy.config.ts`. */
export interface EnvOptions {
	/** Keys the target may hold that sync shouldn't list as undeclared, such as ones the host adds itself. */
	readonly ignore?: readonly string[];
	readonly source: EnvSource;
	readonly target?: EnvTarget;
	readonly variables: Readonly<Record<string, VariableOptions>>;
}

interface DeclaredVariable {
	readonly key: string;
	readonly note: string | null;
	readonly only: readonly string[] | null;
	readonly required: boolean | readonly string[];
	readonly secret: boolean;
	readonly shared: boolean;
}

/** `ship.env` with defaults filled in, or null when the config has none. */
export interface EnvSettings {
	readonly ignore: readonly string[];
	readonly source: EnvSource;
	readonly target: EnvTarget | null;
	readonly variables: readonly DeclaredVariable[];
}

const hasFunctions = (value: unknown, names: readonly string[]): boolean =>
	isObject(value) && typeof value['name'] === 'string' && names.every((name) => typeof value[name] === 'function');

const isSource = (value: unknown): value is EnvSource => hasFunctions(value, ['read', 'describe']);

const isTarget = (value: unknown): value is EnvTarget => hasFunctions(value, ['list', 'create', 'update']);

function keyList(source: Json, key: string, where: string): string[] | null {
	const value: unknown = source[key];
	if (value === undefined) {
		return null;
	}

	const list: readonly unknown[] = Array.isArray(value) ? value : [null];
	const keys = list.filter((item) => typeof item === 'string');
	if (keys.length !== list.length) {
		throw new ConfigError(`${configFileName}: "ship.${where}.${key}" must be a list of names.`);
	}

	return keys;
}

function flag(source: Json, key: string, where: string, fallback: boolean): boolean {
	const value = source[key] ?? fallback;
	if (typeof value !== 'boolean') {
		throw new ConfigError(`${configFileName}: "ship.${where}.${key}" must be true or false.`);
	}

	return value;
}

function readVariable(key: string, value: unknown): DeclaredVariable {
	const where = `env.variables.${key}`;
	if (!/^[a-z_]\w*$/i.test(key)) {
		throw new ConfigError(`${configFileName}: "ship.env.variables" has an invalid variable name "${key}".`);
	}

	const options = isObject(value) ? value : {};
	const required = typeof options['required'] === 'boolean' ? options['required'] : keyList(options, 'required', where);
	return {
		key,
		note: optionalText(options, 'note', `${where}.note`),
		only: keyList(options, 'only', where),
		required: required ?? false,
		secret: flag(options, 'secret', where, true),
		shared: flag(options, 'shared', where, false),
	};
}

/** Reads `ship.env`; the source and target are plugin objects, such as `onePassword()` and `vercel()`. */
export function readEnvSettings(source: Json): EnvSettings | null {
	if (source['env'] === undefined) {
		return null;
	}

	const env = section(source, 'env');
	const envSource = env['source'];
	if (!isSource(envSource)) {
		throw new ConfigError(
			`${configFileName}: "ship.env.source" must be a source plugin, such as onePassword({ ... }).`,
		);
	}

	const target = env['target'] ?? null;
	if (target !== null && !isTarget(target)) {
		throw new ConfigError(`${configFileName}: "ship.env.target" must be a target plugin, such as vercel({ ... }).`);
	}

	const variables = Object.entries(section(env, 'variables'));
	return {
		ignore: keyList(env, 'ignore', 'env') ?? [],
		source: envSource,
		target,
		variables: variables.map(([key, value]) => readVariable(key, value)),
	};
}

/** The declared variables that apply to `environment`, with `required` settled for it. */
export function variablesFor(settings: EnvSettings, environment: string): EnvVariable[] {
	return settings.variables
		.filter(({ only }) => only === null || only.includes(environment))
		.map(({ key, note, required, secret, shared }) => ({
			key,
			note,
			required: required === true || (Array.isArray(required) && required.includes(environment)),
			secret,
			shared,
		}));
}
