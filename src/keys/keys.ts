import * as z from 'zod/mini';

import type { EnvTarget, EnvVariable, KeyOptions, KeySource, PluginContext } from './plugin.js';

import { configProblem, flag, namedRecord, optionalText, options, parseWith, text } from '../config/schema.js';

// Symbol.for, not Symbol: the app's ship.config.ts may load another copy of this package.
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
	const keys = {
		...Object.fromEntries(source.places.map((place) => [place, { [placeMark]: source, place }])),
		...Object.fromEntries(Object.keys(source.keys).map((key) => [key, { [referenceMark]: source, key }])),
		[sourceMark]: source,
	};
	if (!isKeys<Key, Place>(keys)) {
		throw new TypeError('makeKeys: the keys lost their source.');
	}

	return keys;
}

const isObject = (value: unknown): value is Readonly<Record<PropertyKey, unknown>> =>
	typeof value === 'object' && value !== null;

/** Whether `value` is an `EnvTarget` plugin object, such as `vercel({ ... })`. */
export const isTarget = (value: unknown): value is EnvTarget =>
	isObject(value) &&
	typeof value['name'] === 'string' &&
	['list', 'create', 'update'].every((name) => typeof value[name] === 'function');

/** Whether `value` came from a keys plugin, such as `onePasswordKeys(...)`. */
const isKeys = <Key extends string = string, Place extends string = string>(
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

const keyListSchema = namedRecord(
	/^[a-z_]\w*$/i,
	{ example: "{ DATABASE_URL: { note: 'Pooled' } }", keyRule: 'is not a valid variable name' },
	keyOptionsSchema,
);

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
export interface GroupedSource<Key extends string, SharedKey extends string, Place extends string> {
	/** A place for messages: `op://Acme/Live`. */
	readonly describe: (place: string) => string;
	readonly keys: Readonly<Record<Key, KeyOptions<Place>>>;
	/**
	 * When `place` was last edited, or null when it can't say. Every key read
	 * from it is taken to have changed then (see `KeySource.editedAt`).
	 */
	readonly lastEdited?: (context: PluginContext, place: string) => Promise<Date | null>;
	readonly name: string;
	/** The places an environment can pick, such as 1Password items: `['Preview', 'Live']`. */
	readonly places: readonly Place[];
	/** Every non-empty value at `place` (one of `places`, or the shared place). */
	readonly read: (context: PluginContext, place: string) => Promise<ReadonlyMap<string, string>>;
	/** Keys with one value everywhere, and the place that holds them, such as the item `Global`. */
	readonly shared: { readonly keys: Readonly<Record<SharedKey, KeyOptions<Place>>>; readonly place: string } | null;
}

/** The non-empty values of `keys` in `found`. */
const pick = (found: ReadonlyMap<string, string>, keys: readonly string[]): (readonly [string, string])[] =>
	keys.flatMap((key) => {
		const value = found.get(key);
		return value === undefined || value === '' ? [] : [[key, value] as const];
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
export function groupedKeys<Key extends string, SharedKey extends string, Place extends string>(
	source: GroupedSource<Key, SharedKey, Place>,
): Keys<Key | SharedKey, Place> {
	const ownKeys = Object.keys(source.keys);
	const sharedKeys = source.shared === null ? [] : Object.keys(source.shared.keys);
	const sharedPlace = sharedKeys.length === 0 ? undefined : source.shared?.place;
	const isPlace = (place: string): boolean => source.places.some((each) => each === place);
	const { lastEdited } = source;
	return keysOf<Key | SharedKey, Place>({
		describe: (place) =>
			sharedPlace === undefined || place === sharedPlace
				? source.describe(place)
				: `${source.describe(place)} (shared: ${source.describe(sharedPlace)})`,
		...(lastEdited !== undefined && {
			// Each key changed when the place it is read from did.
			editedAt: async (context: PluginContext, place: string): Promise<ReadonlyMap<string, Date>> => {
				const own = isPlace(place) ? await lastEdited(context, place) : null;
				const shared = sharedPlace === undefined ? null : await lastEdited(context, sharedPlace);
				return new Map([
					...(own === null ? [] : ownKeys.map((key) => [key, own] as const)),
					...(shared === null ? [] : sharedKeys.map((key) => [key, shared] as const)),
				]);
			},
		}),
		keys: { ...source.keys, ...source.shared?.keys },
		name: source.name,
		places: source.places,
		problem: () => groupProblem(source.places, ownKeys, sharedKeys),
		read: async (context, place) => {
			const values = isPlace(place) ? pick(await source.read(context, place), ownKeys) : [];
			const shared = sharedPlace === undefined ? [] : pick(await source.read(context, sharedPlace), sharedKeys);
			return new Map([...values, ...shared]);
		},
		shared: sharedPlace === undefined ? null : { keys: sharedKeys, place: sharedPlace },
	});
}

/** The place holding the one value of `reference` for every environment, or null when it isn't a shared key. */
export function sharedPlaceOf(reference: KeyReference): string | null {
	const shared = referenceSource(reference).shared;
	return shared?.keys.includes(reference.key) === true ? shared.place : null;
}

/** Where a shared key is read from, for messages: `keys.SLACK_BOT_TOKEN (op://Acme/Global)`. */
export function describeSharedKey(reference: KeyReference): string {
	const place = sharedPlaceOf(reference);
	const where = place === null ? 'not a shared key' : referenceSource(reference).describe(place);
	return `keys.${reference.key} (${where})`;
}

/** The value of a shared key, such as the Slack token; an error when it has none. */
export async function readSharedKey(context: PluginContext, reference: KeyReference): Promise<string> {
	const place = sharedPlaceOf(reference);
	if (place === null) {
		throw new Error(`keys.${reference.key} is not a shared key: list it in shared.keys.`);
	}

	const source = referenceSource(reference);
	const value = (await source.read(context, place)).get(reference.key);
	if (value === undefined) {
		throw new Error(`${reference.key} has no value in ${source.describe(place)}.`);
	}

	return value;
}
