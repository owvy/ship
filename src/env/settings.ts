import type { EnvSource, EnvTarget, EnvVariable } from './plugin.js';

import {
	ConfigError,
	configFileName,
	isObject,
	type Json,
	onlyKnownKeys,
	optionalText,
	section,
} from '../config-values.js';

/** A variable as written under `ship.envVariables`; every key is optional. */
export interface VariableOptions {
	/** Why it exists or how to handle it; kept as the comment where the target has one. */
	readonly note?: string;
	/** `true`: every environment needs it; a list: only those do. */
	readonly required?: boolean | readonly string[];
	/** `false` for values that may be shown, such as public keys. Default `true`. */
	readonly secret?: boolean;
}

/** A declared variable, as `ship.envVariables` has it. */
export interface DeclaredVariable {
	readonly key: string;
	readonly note: string | null;
	readonly required: boolean | readonly string[];
	readonly secret: boolean;
}

const hasFunctions = (value: unknown, names: readonly string[]): boolean =>
	isObject(value) && typeof value['name'] === 'string' && names.every((name) => typeof value[name] === 'function');

/** Whether `value` is an `EnvSource` plugin object. */
export const isSource = (value: unknown): value is EnvSource => hasFunctions(value, ['read', 'describe']);

/** Whether `value` is an `EnvTarget` plugin object. */
export const isTarget = (value: unknown): value is EnvTarget => hasFunctions(value, ['list', 'create', 'update']);

/** `required` as a boolean, or a list that names only environments there are. */
function readRequired(options: Json, where: string, environments: readonly string[]): boolean | string[] {
	const value: unknown = options['required'] ?? false;
	if (typeof value === 'boolean') {
		return value;
	}

	const list: readonly unknown[] = Array.isArray(value) ? value : [null];
	const keys = list.filter((item) => typeof item === 'string');
	if (keys.length !== list.length) {
		throw new ConfigError(`${configFileName}: "ship.${where}.required" must be true, false or a list of environments.`);
	}

	const unknown = keys.find((key) => !environments.includes(key));
	if (unknown !== undefined) {
		throw new ConfigError(
			`${configFileName}: "ship.${where}.required" names "${unknown}", which is not an environment. Use ${environments.length > 0 ? environments.join(', ') : 'a key of ship.environments'}.`,
		);
	}

	return keys;
}

const variableKeys = Object.keys({ note: true, required: true, secret: true } satisfies Record<
	keyof VariableOptions,
	true
>);

function readVariable(key: string, value: unknown, environments: readonly string[]): DeclaredVariable {
	const where = `envVariables.${key}`;
	if (!/^[a-z_]\w*$/i.test(key)) {
		throw new ConfigError(`${configFileName}: "ship.envVariables" has an invalid variable name "${key}".`);
	}

	if (!isObject(value)) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be an object, such as { required: true }.`);
	}

	const options = value;
	onlyKnownKeys(options, variableKeys, where);
	const secret = options['secret'] ?? true;
	if (typeof secret !== 'boolean') {
		throw new ConfigError(`${configFileName}: "ship.${where}.secret" must be true or false.`);
	}

	return {
		key,
		note: optionalText(options, 'note', `${where}.note`),
		required: readRequired(options, where, environments),
		secret,
	};
}

/** Reads `ship.envVariables`; a `required` list may only name `environments`. */
export function readEnvVariables(source: Json, environments: readonly string[]): DeclaredVariable[] {
	return Object.entries(section(source, 'envVariables')).map(([key, value]) => readVariable(key, value, environments));
}

/**
 * The variables of `environment`: the declared ones, then every other one
 * the source holds (`found`), as secrets.
 */
export function variablesFor(
	declaredVariables: readonly DeclaredVariable[],
	environment: string,
	found: Iterable<string>,
): EnvVariable[] {
	const declared = new Map(declaredVariables.map((variable) => [variable.key, variable]));
	const variables: EnvVariable[] = declaredVariables.map(({ key, note, required, secret }) => ({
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
