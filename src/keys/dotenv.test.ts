import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';

import type { EnvVariable } from './plugin.js';

import { dotenvText } from './dotenv.js';

const variable = (key: string): EnvVariable => ({ key, note: null, required: false });
const header = "# Written by owvy-ship env pull. Don't commit it.\n";

describe('dotenvText', () => {
	it('writes values that Node reads back unchanged, quoting only when needed', () => {
		const values = new Map([
			['URL', 'postgres://u@h:5432/db'],
			['TEXT', String.raw`a b "c" \ d # e`],
			['QUOTE', "it's"],
			['KEY', '-----BEGIN KEY-----\nabc\n-----END KEY-----'],
			['EMPTY', ''],
		]);
		const text = dotenvText([...values].map(([key, value]) => ({ value, variable: variable(key) })));
		expect(text).toBe(
			`${header}URL=postgres://u@h:5432/db\nTEXT='a b "c" \\ d # e'\nQUOTE="it's"\nKEY="-----BEGIN KEY-----\\nabc\\n-----END KEY-----"\nEMPTY=\n`,
		);
		// Node 26's parseEnv returns an object without a prototype; only its entries matter.
		expect({ ...parseEnv(text) }).toStrictEqual(Object.fromEntries(values));
	});

	it('refuses a value that no .env reader would give back, naming the key and not the value', () => {
		expect(() => dotenvText([{ value: 'line one\nsaid "hi"', variable: variable('NOTE') }])).toThrow(
			/^NOTE can't go in a \.env file as it is/,
		);
		expect(() => dotenvText([{ value: String.raw`a\nb'`, variable: variable('PATH_LIKE') }])).toThrow(/PATH_LIKE/);
	});

	it('refuses a value with a $: Next.js reads `$sword` as a variable even in single quotes, and Node keeps `\\$`', () => {
		for (const value of ['pa$sword', '$', 'a $b c']) {
			expect(() => dotenvText([{ value, variable: variable('DB_PASSWORD') }])).toThrow(
				"DB_PASSWORD can't go in a .env file as it is: it has a $, or a line break with a quote or backslash, which .env readers don't all read back the same. Read it with your source's own tool instead.",
			);
		}
	});
});
