import * as z from 'zod/mini';

import type { EnvTarget, EnvVariable, KeyOptions, KeySource } from './plugin.js';

import { configProblem, flag, namedRecord, optionalText, options, parseWith, text } from '../config-values.js';

// Symbol.for, not Symbol: the app's owvy.config.ts may load another copy of this package.
const sourceMark: unique symbol = Symbol.for('@owvy/ship/keys');
const referenceMark: unique symbol = Symbol.for('@owvy/ship/key-reference');

/** A key's value for one step, such as `{ DATABASE_URL: keys.DATABASE_URL_UNPOOLED }`; read for the step's environment. */
export interface KeyReference {
	readonly [referenceMark]: KeySource;
	readonly key: string;
}

/** What a keys plugin returns: a reference for each key, plus its source for ship. */
export type Keys<Key extends string = string> = Readonly<Record<Key, KeyReference>> & {
	readonly [sourceMark]: KeySource;
};

/** The object apps use from a plugin's `KeySource`: `keys.DATABASE_URL` is a reference to that key. */
export function makeKeys<Key extends string>(
	source: KeySource & { readonly keys: Readonly<Record<Key, KeyOptions>> },
): Keys<Key> {
	const keys: Record<string, KeyReference> = {};
	for (const key of Object.keys(source.keys)) {
		keys[key] = { [referenceMark]: source, key };
	}

	const result = Object.assign(keys, { [sourceMark]: source });
	if (!isKeys<Key>(result)) {
		throw new TypeError('makeKeys: the keys lost their source.');
	}

	return result;
}

const isObject = (value: unknown): value is Readonly<Record<PropertyKey, unknown>> =>
	typeof value === 'object' && value !== null;

/** Whether `value` is an `EnvTarget` plugin object, such as `vercel({ ... })`. */
export const isTarget = (value: unknown): value is EnvTarget =>
	isObject(value) &&
	typeof value['name'] === 'string' &&
	['list', 'create', 'update'].every((name) => typeof value[name] === 'function');

/** Whether `value` came from a keys plugin, such as `onePasswordKeys(...)`. */
export const isKeys = <Key extends string = string>(value: unknown): value is Keys<Key> =>
	isObject(value) && Object.hasOwn(value, sourceMark);

/** Whether `value` is a reference such as `keys.DATABASE_URL`. */
export const isKeyReference = (value: unknown): value is KeyReference =>
	isObject(value) && Object.hasOwn(value, referenceMark);

/** The source behind `keys`. */
export const sourceOf = (keys: Keys): KeySource => keys[sourceMark];

/** The source a reference belongs to. */
export const referenceSource = (reference: KeyReference): KeySource => reference[referenceMark];

/** A key's options with their defaults. */
export interface CheckedKey {
	readonly copy: boolean;
	readonly key: string;
	readonly note: string | null;
	readonly required: boolean | readonly string[];
	readonly shared: boolean;
}

const trueFalseOrList = 'must be true, false or a list of environments';
const environmentList = z.array(text());
const requiredSchema = z._default(z.union([z.boolean(), environmentList], { error: trueFalseOrList }), true);

/** One key's options, checked: a typo such as `requird` is an error. */
const keyOptionsSchema: z.ZodMiniType<Omit<CheckedKey, 'key'>> = options(
	{ copy: flag(true), note: optionalText(), required: requiredSchema, shared: flag() } satisfies Record<
		keyof KeyOptions,
		z.core.SomeType
	>,
	{ notObject: "must be an object, such as { note: 'Why it exists' } or {}" },
);

const keyListSchema = namedRecord(/^[a-z_]\w*$/i, 'is not a valid variable name', keyOptionsSchema);

/**
 * The keys of `source` with their defaults, checked; `path` is where they
 * are used, for errors. A `required` list may only name `environments`.
 */
export function checkKeys(
	source: KeySource,
	path: readonly PropertyKey[],
	environments: readonly string[],
): CheckedKey[] {
	const checked = parseWith(keyListSchema, source.keys, path);
	return Object.entries(checked).map(([key, each]) => {
		const unknown =
			typeof each.required === 'boolean' ? undefined : each.required.find((name) => !environments.includes(name));
		if (unknown !== undefined) {
			throw configProblem(
				[...path, key, 'required'],
				`names "${unknown}", which is not an environment. Use ${environments.join(', ')}`,
			);
		}

		return { key, ...each };
	});
}

/** The keys of `source` as they apply to `environment`, in the order they are listed. */
export const variablesFor = (keys: readonly CheckedKey[], environment: string): EnvVariable[] =>
	keys.map(({ key, note, required }) => ({
		key,
		note,
		required: required === true || (Array.isArray(required) && required.includes(environment)),
	}));
