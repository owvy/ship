import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { KeyOptions, PluginContext } from '../env/plugin.js';

import { type Keys, makeKeys } from '../env/keys.js';
import { parseDotenv } from '../env/plan.js';

/** Where the keys are in `.env` files. */
export interface EnvFilesOptions {
	/**
	 * The files of each environment, by its key in `ship.environments`, such
	 * as `{ local: ['.env', '.env.local'] }`, and `shared`: the files that
	 * keys with `shared: true` come from. A later file wins over an earlier one.
	 */
	readonly files: Readonly<Record<string, readonly string[]>>;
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

/** The keys an app uses, kept in `.env` files: `envFileKeys({ files: { local: ['.env.local'] } }, { API_KEY: {} })`. */
export function envFileKeys<Key extends string>(
	options: EnvFilesOptions,
	keys: Readonly<Record<Key, KeyOptions>>,
): Keys<Key> {
	const entries = Object.entries<KeyOptions>(keys);
	const sharedKeys = entries.filter(([, each]) => each.shared === true).map(([key]) => key);
	const filesOf = (environment: string): readonly string[] | undefined =>
		environment === 'shared' ? undefined : options.files[environment];
	const sharedFiles = options.files['shared'] ?? [];

	return makeKeys({
		describe: (environment) => (filesOf(environment) ?? []).join(', '),
		keys,
		name: '.env files',
		problem: (environment) => {
			if (filesOf(environment) === undefined) {
				return `has no .env files. Add them to envFileKeys: files: { ${environment}: ['.env.${environment}'] }`;
			}

			return sharedKeys.length > 0 && sharedFiles.length === 0
				? `has shared keys (${sharedKeys.join(', ')}) but no shared files. Add files: { shared: ['.env'] } to envFileKeys`
				: null;
		},
		read: async (context, environment) => {
			const own = await readFiles(context, filesOf(environment) ?? []);
			const shared = sharedKeys.length === 0 ? new Map<string, string>() : await readFiles(context, sharedFiles);
			const values = new Map<string, string>();
			for (const [key, each] of entries) {
				const value = (each.shared === true ? shared : own).get(key);
				if (value !== undefined && value !== '') {
					values.set(key, value);
				}
			}

			return values;
		},
	});
}
