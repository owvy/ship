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

/** A declared variable, as `ship.envVariables` has it. */
export interface DeclaredVariable {
	readonly key: string;
	readonly note: string | null;
	readonly only: readonly string[] | null;
	readonly required: boolean | readonly string[];
	readonly secret: boolean;
}

const hasFunctions = (value: unknown, names: readonly string[]): boolean =>
	isObject(value) && typeof value['name'] === 'string' && names.every((name) => typeof value[name] === 'function');

/** Whether `value` is an `EnvSource` plugin object. */
export const isSource = (value: unknown): value is EnvSource => hasFunctions(value, ['read', 'describe']);

/** Whether `value` is an `EnvTarget` plugin object. */
export const isTarget = (value: unknown): value is EnvTarget => hasFunctions(value, ['list', 'create', 'update']);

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

/** Reads `ship.envVariables`. */
export function readEnvVariables(source: Json): DeclaredVariable[] {
	return Object.entries(section(source, 'envVariables')).map(([key, value]) => readVariable(key, value));
}

/**
 * The variables of `environment`: the declared ones it gets, then every
 * other one the source holds (`found`), as secrets. A variable declared
 * `only` for other environments is left out even when the source has it.
 */
export function variablesFor(
	declaredVariables: readonly DeclaredVariable[],
	environment: string,
	found: Iterable<string>,
): EnvVariable[] {
	const declared = new Map(declaredVariables.map((variable) => [variable.key, variable]));
	const variables: EnvVariable[] = declaredVariables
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
