import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { EnvSource } from '../env/plugin.js';

import { parseDotenv } from '../env/plan.js';

/**
 * Reads an environment's values from `.env` files, relative to the
 * repository: `envFiles('.env', '.env.production')`. A later file wins over
 * an earlier one; a missing file is an error.
 */
export function envFiles(...files: readonly string[]): EnvSource {
	return {
		describe: () => files.join(', '),
		name: '.env files',
		read: async (context) => {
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

			return new Map([...values].filter(([, value]) => value !== ''));
		},
	};
}
