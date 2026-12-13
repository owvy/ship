import type { EnvSource, EnvTarget, EnvVariable } from './plugin.js';

import { ConfigError, configFileName, isObject, type Json, optionalText, section } from '../config-values.js';

/** A variable as written under `ship.envVariables`; every key is optional. */
export interface VariableOptions {
	/** Why it exists or how to handle it; kept as the comment where the target has one. */
	readonly note?: string;
	/** Only these environments get it; all of them when left out. */
	readonly only?: readonly string[];
	/** `true`: every environment needs it; a list: only those do. */
	readonly required?: boolean | readonly string[];
	/** `false` for values that may be shown, such as public keys. Default `true`. */
	readonly secret?: boolean;
}

interface DeclaredVariable {
	readonly key: string;
	readonly note: string | null;
	readonly only: readonly string[] | null;
	readonly required: boolean | readonly string[];
	readonly secret: boolean;
}

/** `envSource`, `syncEnv` and `envVariables` with defaults filled in. */
export interface EnvSettings {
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

function readVariable(key: string, value: unknown): DeclaredVariable {
	const where = `envVariables.${key}`;
	if (!/^[a-z_]\w*$/i.test(key)) {
		throw new ConfigError(`${configFileName}: "ship.envVariables" has an invalid variable name "${key}".`);
	}

	const options = isObject(value) ? value : {};
	const secret = options['secret'] ?? true;
	if (typeof secret !== 'boolean') {
		throw new ConfigError(`${configFileName}: "ship.${where}.secret" must be true or false.`);
	}

	const required = typeof options['required'] === 'boolean' ? options['required'] : keyList(options, 'required', where);
	return {
		key,
		note: optionalText(options, 'note', `${where}.note`),
		only: keyList(options, 'only', where),
		required: required ?? false,
		secret,
	};
}

/** Reads `envSource` (a plugin such as `onePassword()`), `syncEnv` (such as `vercel()`) and `envVariables`. */
export function readEnvSettings(source: Json): EnvSettings | null {
	const envSource = source['envSource'] ?? null;
	const target = source['syncEnv'] ?? null;
	const variables = Object.entries(section(source, 'envVariables'));
	if (envSource === null) {
		if (target !== null || variables.length > 0) {
			throw new ConfigError(`${configFileName}: "ship.syncEnv" and "ship.envVariables" need "ship.envSource".`);
		}

		return null;
	}

	if (!isSource(envSource)) {
		throw new ConfigError(`${configFileName}: "ship.envSource" must be a source plugin, such as onePassword({ ... }).`);
	}

	if (target !== null && !isTarget(target)) {
		throw new ConfigError(`${configFileName}: "ship.syncEnv" must be a target plugin, such as vercel({ ... }).`);
	}

	return { source: envSource, target, variables: variables.map(([key, value]) => readVariable(key, value)) };
}

/**
 * The variables of `environment`: the declared ones it gets, then every
 * other one the source holds (`found`), as secrets. A variable declared
 * `only` for other environments is left out even when the source has it.
 */
export function variablesFor(settings: EnvSettings, environment: string, found: Iterable<string>): EnvVariable[] {
	const declared = new Map(settings.variables.map((variable) => [variable.key, variable]));
	const variables: EnvVariable[] = settings.variables
		.filter(({ only }) => only === null || only.includes(environment))
		.map(({ key, note, required, secret }) => ({
			key,
			note,
			required: required === true || (Array.isArray(required) && required.includes(environment)),
			secret,
		}));
	const others = [...found].filter((key) => !declared.has(key)).toSorted((a, b) => a.localeCompare(b));
	for (const key of others) {
		variables.push({ key, note: null, required: false, secret: true });
	}

	return variables;
}
