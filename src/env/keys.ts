import * as z from 'zod/mini';

import type { EnvTarget, EnvVariable, KeyOptions, KeySource, PluginContext } from './plugin.js';

import { configProblem, flag, namedRecord, optionalText, options, parseWith, text } from '../config-values.js';

// Symbol.for, not Symbol: the app's owvy.config.ts may load another copy of this package.
const sourceMark: unique symbol = Symbol.for('@owvy/ship/keys');
const referenceMark: unique symbol = Symbol.for('@owvy/ship/key-reference');
const placeMark: unique symbol = Symbol.for('@owvy/ship/key-place');

/** A key's value for one step, such as `{ DATABASE_URL: keys.DATABASE_URL_UNPOOLED }`; read from the step's environment's place. */
export interface KeyReference {
	readonly [referenceMark]: KeySource;
	readonly key: string;
}

/** One place's keys, such as `keys.Preview`: what an environment's `keys` is. */
export interface KeyPlace {
	readonly [placeMark]: KeySource;
	readonly place: string;
}

/** What a keys plugin returns: a reference for each key, the keys of each place, and its source for ship. */
export type Keys<Key extends string = string, Place extends string = string> = Readonly<Record<Key, KeyReference>> &
	Readonly<Record<Place, KeyPlace>> & { readonly [sourceMark]: KeySource };

/**
 * The object apps use from a plugin's `KeySource`: `keys.DATABASE_URL` is
 * a reference to that key, and `keys.Live` the keys of the place `Live`.
 */
export const makeKeys = <Key extends string, const Place extends string>(
	source: KeySource & {
		readonly keys: Readonly<Record<Key, KeyOptions<NoInfer<Place>>>>;
		readonly places: readonly Place[];
	},
): Keys<Key, Place> => keysOf<Key, Place>(source);

/** `makeKeys` for a source whose keys and places `Key` and `Place` name. */
function keysOf<Key extends string, Place extends string>(source: KeySource): Keys<Key, Place> {
	const keys: Record<string, KeyPlace | KeyReference> = {};
	for (const place of source.places) {
		keys[place] = { [placeMark]: source, place };
	}

	for (const key of Object.keys(source.keys)) {
		keys[key] = { [referenceMark]: source, key };
	}

	const result = Object.assign(keys, { [sourceMark]: source });
	if (!isKeys<Key, Place>(result)) {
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
export const isKeys = <Key extends string = string, Place extends string = string>(
	value: unknown,
): value is Keys<Key, Place> => isObject(value) && Object.hasOwn(value, sourceMark);

/** Whether `value` is one place's keys, such as `keys.Preview`. */
export const isKeyPlace = (value: unknown): value is KeyPlace => isObject(value) && Object.hasOwn(value, placeMark);

/** The source behind one place's keys. */
export const placeSource = (place: KeyPlace): KeySource => place[placeMark];

/** Whether `value` is a reference such as `keys.DATABASE_URL`. */
export const isKeyReference = (value: unknown): value is KeyReference =>
	isObject(value) && Object.hasOwn(value, referenceMark);

/** The source behind `keys`. */
export const sourceOf = <Key extends string, Place extends string>(keys: Keys<Key, Place>): KeySource =>
	keys[sourceMark];

/** The source a reference belongs to. */
export const referenceSource = (reference: KeyReference): KeySource => reference[referenceMark];

/** A key's options with their defaults. */
export interface CheckedKey {
	readonly copy: boolean;
	readonly key: string;
	readonly note: string | null;
	readonly required: boolean | readonly string[];
}

const trueFalseOrList = "must be true, false or a list of places, such as ['Live']";
const environmentList = z.array(text());
const requiredSchema = z._default(z.union([z.boolean(), environmentList], { error: trueFalseOrList }), true);

/** One key's options, checked: a typo such as `requird` is an error. */
const keyOptionsSchema: z.ZodMiniType<Omit<CheckedKey, 'key'>> = options(
	{ copy: flag(true), note: optionalText(), required: requiredSchema } satisfies Record<
		keyof KeyOptions,
		z.core.SomeType
	>,
	{ notObject: "must be an object, such as { note: 'Why it exists' } or {}" },
);

const keyListSchema = namedRecord(/^[a-z_]\w*$/i, 'is not a valid variable name', keyOptionsSchema);

/**
 * The keys of `source` with their defaults, checked; `path` is where they
 * are used, for errors. A `required` list may only name its places.
 */
export function checkKeys(source: KeySource, path: readonly PropertyKey[]): CheckedKey[] {
	const places = source.places;
	const checked = parseWith(keyListSchema, source.keys, path);
	return Object.entries(checked).map(([key, each]) => {
		const unknown =
			typeof each.required === 'boolean' ? undefined : each.required.find((name) => !places.includes(name));
		if (unknown !== undefined) {
			throw configProblem([...path, key, 'required'], `names "${unknown}", which is not one of ${places.join(', ')}`);
		}

		return { key, ...each };
	});
}

/** The keys as they apply to `place`, in the order they are listed. */
export const variablesFor = (keys: readonly CheckedKey[], place: string): EnvVariable[] =>
	keys.map(({ key, note, required }) => ({
		key,
		note,
		required: required === true || (Array.isArray(required) && required.includes(place)),
	}));

/** How a plugin with named places and one shared place reads keys, for `groupedKeys`. */
export interface GroupedSource<Where, Key extends string, SharedKey extends string, Place extends string> {
	/** Where a place is, for messages: `op://Acme/Live`. */
	readonly describe: (where: Where) => string;
	readonly keys: Readonly<Record<Key, KeyOptions<Place>>>;
	readonly name: string;
	/** Each place by name, such as `{ Live: 'Live' }` (1Password items) or `{ local: ['.env.local'] }`. */
	readonly places: Readonly<Partial<Record<Place, Where>>>;
	/** Every non-empty value at `where`. */
	readonly read: (context: PluginContext, where: Where) => Promise<ReadonlyMap<string, string>>;
	readonly shared: { readonly keys: Readonly<Record<SharedKey, KeyOptions<Place>>>; readonly where: Where } | null;
}

/** The non-empty values of `keys` in `found`. */
const pick = (found: ReadonlyMap<string, string>, keys: readonly string[]): [string, string][] =>
	keys.flatMap((key) => {
		const value = found.get(key);
		return value === undefined || value === '' ? [] : [[key, value]];
	});

/** Why the keys and places of a grouped source clash, or null. */
function groupProblem(
	places: readonly string[],
	ownKeys: readonly string[],
	sharedKeys: readonly string[],
): string | null {
	const twice = sharedKeys.filter((key) => ownKeys.includes(key));
	if (twice.length > 0) {
		return `lists ${twice.join(', ')} both in keys and in shared.keys. Keep each key in one of them`;
	}

	const clash = places.find((place) => ownKeys.includes(place) || sharedKeys.includes(place));
	return clash === undefined ? null : `has a place and a key both named ${clash}. Rename one of them`;
}

/**
 * Keys read from the place an environment picks (`keys`) and from one
 * shared place (`shared.keys`), such as 1Password items.
 */
export function groupedKeys<Where, Key extends string, SharedKey extends string, Place extends string>(
	source: GroupedSource<Where, Key, SharedKey, Place>,
): Keys<Key | SharedKey, Place> {
	const ownKeys = Object.keys(source.keys);
	const sharedKeys = source.shared === null ? [] : Object.keys(source.shared.keys);
	const places = new Map<string, Where>();
	const placeNames: string[] = [];
	for (const [place, where] of Object.entries<Where | undefined>(source.places)) {
		if (where === undefined) {
			continue;
		}

		places.set(place, where);
		placeNames.push(place);
	}

	const sharedWhere = source.shared?.where;
	const describe = (where: Where | undefined): string => (where === undefined ? '?' : source.describe(where));

	return keysOf<Key | SharedKey, Place>({
		describe: (place) => {
			const own = describe(places.get(place));
			return sharedWhere === undefined || sharedKeys.length === 0 ? own : `${own} (shared: ${describe(sharedWhere)})`;
		},
		keys: { ...source.keys, ...source.shared?.keys },
		name: source.name,
		places: placeNames,
		problem: () => groupProblem(placeNames, ownKeys, sharedKeys),
		read: async (context, place) => {
			const own = places.get(place);
			const values = own === undefined ? [] : pick(await source.read(context, own), ownKeys);
			const shared = sharedWhere === undefined ? [] : pick(await source.read(context, sharedWhere), sharedKeys);
			return new Map([...values, ...shared]);
		},
	});
}
