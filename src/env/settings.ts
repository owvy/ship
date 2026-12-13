import * as z from 'zod/mini';

import type { EnvSource, EnvTarget, EnvVariable } from './plugin.js';

import { configProblem, flag, isObject, namedRecord, optionalText, options, text } from '../config-values.js';

/** A variable as written under `ship.envVariables`; every key is optional. */
export interface VariableOptions {
	/** Why it exists or how to handle it; kept as the comment where the target has one. */
	readonly note?: string;
	/** `true`: every environment needs it; a list: only those do. */
	readonly required?: boolean | readonly string[];
	/** `false` for values that may be shown, such as public keys. Default `true`. */
	readonly secret?: boolean;
	/** `false` keeps it out of `envTo`, for a value only deploy commands read, such as a migration URL. Default `true`. */
	readonly sync?: boolean;
}

/** A declared variable, as `ship.envVariables` has it. */
export interface DeclaredVariable {
	readonly key: string;
	readonly note: string | null;
	readonly required: boolean | readonly string[];
	readonly secret: boolean;
	readonly sync: boolean;
}

const hasFunctions = (value: unknown, names: readonly string[]): boolean =>
	isObject(value) && typeof value['name'] === 'string' && names.every((name) => typeof value[name] === 'function');

/** Whether `value` is an `EnvSource` plugin object. */
export const isSource = (value: unknown): value is EnvSource => hasFunctions(value, ['read', 'describe']);

/** Whether `value` is an `EnvTarget` plugin object. */
export const isTarget = (value: unknown): value is EnvTarget => hasFunctions(value, ['list', 'create', 'update']);

const trueFalseOrList = 'must be true, false or a list of environments';
const environmentList = z.array(text());
const requiredSchema = z._default(z.union([z.boolean(), environmentList], { error: trueFalseOrList }), false);

const variableSchema = options(
	{ note: optionalText(), required: requiredSchema, secret: flag(true), sync: flag(true) } satisfies Record<
		keyof VariableOptions,
		z.core.SomeType
	>,
	{ notObject: 'must be an object, such as { required: true }' },
);

/** The `envVariables` schema, keyed by variable name. */
export const envVariablesSchema: z.ZodMiniType<Record<string, Omit<DeclaredVariable, 'key'>>> = namedRecord(
	/^[a-z_]\w*$/i,
	'is not a valid variable name',
	variableSchema,
);

/** The checked `ship.envVariables` as a list; a `required` list may only name `environments`. */
export function readEnvVariables(
	checked: Readonly<Record<string, Omit<DeclaredVariable, 'key'>>>,
	environments: readonly string[],
): DeclaredVariable[] {
	return Object.entries(checked).map(([key, each]) => {
		const unknown =
			typeof each.required === 'boolean' ? undefined : each.required.find((name) => !environments.includes(name));
		if (unknown !== undefined) {
			const choices = environments.length > 0 ? environments.join(', ') : 'a key of ship.environments';
			throw configProblem(
				['envVariables', key, 'required'],
				`names "${unknown}", which is not an environment. Use ${choices}`,
			);
		}

		return { key, ...each };
	});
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
