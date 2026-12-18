import type { KeyOptions } from '../keys/plugin.js';

import { groupedKeys, type Keys } from '../keys/keys.js';

/** Which environment variables hold an app's keys, such as GitHub secrets passed to a job. */
export interface EnvKeysOptions<Place extends string, Key extends string, SharedKey extends string> {
	/** The keys each environment reads, by the variable `variable` names for its place. */
	readonly keys: Readonly<Record<Key, KeyOptions<NoInfer<Place>>>>;
	/** The sets an environment can pick, such as `['Preview', 'Live']`; an environment picks one: `keys: keys.Live`. */
	readonly places: readonly Place[];
	/** Keys with one value for every environment, each read from the variable with its own name, such as `SLACK_BOT_TOKEN`. */
	readonly shared?: Readonly<Record<SharedKey, KeyOptions<NoInfer<Place>>>>;
	/**
	 * The variable holding `key` for `place`. Default: the place in capitals,
	 * then the key, so `DATABASE_URL` of `Live` is `LIVE_DATABASE_URL`.
	 */
	readonly variable?: (key: string, place: string) => string;
}

/** `LIVE_DATABASE_URL` for `DATABASE_URL` of `Live`; each other character of the place becomes `_`. */
const prefixed = (key: string, place: string): string => `${place.replaceAll(/[^\da-z]/giu, '_').toUpperCase()}_${key}`;

/** The name of the place shared keys are read from, by their own names; messages show it as `env *`. */
const sharedPlace = '(shared)';

/**
 * The keys an app uses, read from environment variables, such as the
 * GitHub secrets a deploy job passes in `env:`. Meant for CI, where deploy
 * only reads the keys its own steps need (with `syncKeysOnDeploy: 'never'`).
 * Each environment reads `keys` from the variables of the place it picks
 * (`LIVE_DATABASE_URL`), and `shared` from the variable with the key's name.
 * An empty variable counts as missing, as GitHub passes a secret it lacks.
 *
 * ```ts
 * const keys = envKeys({
 *   places: ['Preview', 'Live'],
 *   keys: { DATABASE_URL_UNPOOLED: {} },
 *   shared: { SLACK_BOT_TOKEN: {} },
 * });
 * ```
 */
export function envKeys<const Place extends string, Key extends string, SharedKey extends string = never>(
	options: EnvKeysOptions<Place, Key, SharedKey>,
): Keys<Key | SharedKey, Place> {
	const { places, shared, variable = prefixed } = options;
	// `Live` and `live` would read the same variables: one environment would get the other's keys.
	const names = places.map((place) => variable('*', place));
	const clash = names.find((name, index) => names.indexOf(name) !== index);
	if (clash !== undefined) {
		throw new Error(`envKeys: two places read ${clash}. Rename one, or name the variables with variable.`);
	}

	// groupedKeys takes the own keys from a place and the shared keys from the shared place; it ignores the rest.
	const listed = Object.keys({ ...options.keys, ...shared });
	return groupedKeys({
		describe: (place: string) => `env ${place === sharedPlace ? '*' : variable('*', place)}`,
		keys: options.keys,
		name: 'Environment variables',
		places,
		// eslint-disable-next-line @typescript-eslint/require-await -- read is async for other sources; variables are at hand
		read: async (context, place) =>
			new Map(
				listed.map((key) => [key, context.env[place === sharedPlace ? key : variable(key, place)] ?? ''] as const),
			),
		shared: shared === undefined ? null : { keys: shared, place: sharedPlace },
	});
}
