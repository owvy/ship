import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { KeyOptions, PluginContext } from '../env/plugin.js';

import { groupedKeys, type Keys } from '../env/keys.js';
import { parseDotenv } from '../env/plan.js';

/** Where an app's keys are in `.env` files, and which keys. */
export interface EnvFilesOptions<Place extends string, Key extends string, SharedKey extends string> {
	/**
	 * Named sets of files an environment can read, such as
	 * `{ local: ['.env', '.env.local'] }`; an environment picks one:
	 * `keys: keys.local`. A later file wins.
	 */
	readonly files: Readonly<Record<Place, readonly string[]>>;
	/** The keys each environment reads from its files. A `required` list names sets: `['local']`. */
	readonly keys: Readonly<Record<Key, KeyOptions<NoInfer<Place>>>>;
	/** Keys with one value for every environment, from other files: `{ files: ['.env'], keys: { ... } }`. */
	readonly shared?: {
		readonly files: readonly string[];
		readonly keys: Readonly<Record<SharedKey, KeyOptions<NoInfer<Place>>>>;
	};
}

/** The values of `files`, relative to the repository; a missing file is an error. */
async function readFiles(context: PluginContext, files: readonly string[]): Promise<Map<string, string>> {
	const values = new Map<string, string>();
	for (const name of files) {
		const file = path.resolve(context.rootDirectory, name);
		if (!existsSync(file)) {
			throw new Error(`${name} doesn't exist.`);
		}

		const parsed = parseDotenv(await readFile(file, 'utf8'));
		for (const [key, value] of parsed) {
			values.set(key, value);
		}
	}

	return values;
}

/** The keys an app uses, kept in `.env` files: `envFileKeys({ files: { local: ['.env.local'] }, keys: { API_KEY: {} } })`. */
export function envFileKeys<const Place extends string, Key extends string, SharedKey extends string = never>(
	options: EnvFilesOptions<Place, Key, SharedKey>,
): Keys<Key | SharedKey, Place> {
	const { shared } = options;
	return groupedKeys({
		describe: (list: readonly string[]) => list.join(', '),
		keys: options.keys,
		name: '.env files',
		places: options.files,
		read: readFiles,
		shared: shared === undefined ? null : { keys: shared.keys, where: shared.files },
	});
}
