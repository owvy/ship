import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { EnvSource } from '../env/plugin.js';

import { parseDotenv } from '../env/plan.js';

/**
 * Reads values from `.env` files, by environment key:
 * `envFiles({ production: ['.env', '.env.production'] })`. A later file
 * wins over an earlier one; a missing file is an error.
 */
export function envFiles(files: Readonly<Record<string, string | readonly string[]>>): EnvSource {
	const filesFor = (environment: string): readonly string[] => {
		const named = files[environment];
		if (named === undefined) {
			throw new Error(`envFiles() has no files for "${environment}".`);
		}

		return typeof named === 'string' ? [named] : named;
	};

	return {
		describe: (environment) => filesFor(environment).join(', '),
		name: '.env files',
		read: async (context, environment) => {
			const values = new Map<string, string>();
			for (const name of filesFor(environment)) {
				const file = path.resolve(context.rootDirectory, name);
				if (!existsSync(file)) {
					throw new Error(`${name} doesn't exist.`);
				}

				const parsed = parseDotenv(await readFile(file, 'utf8'));
				for (const [key, value] of parsed) {
					values.set(key, value);
				}
			}

			return new Map([...values].filter(([, value]) => value !== ''));
		},
	};
}
