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
			['TEXT', String.raw`a b "c" \ d # e $f`],
			['QUOTE', "it's"],
			['KEY', '-----BEGIN KEY-----\nabc\n-----END KEY-----'],
			['EMPTY', ''],
		]);
		const text = dotenvText([...values].map(([key, value]) => ({ value, variable: variable(key) })));
		expect(text).toBe(
			`${header}URL=postgres://u@h:5432/db\nTEXT='a b "c" \\ d # e $f'\nQUOTE="it's"\nKEY="-----BEGIN KEY-----\\nabc\\n-----END KEY-----"\nEMPTY=\n`,
		);
		expect(parseEnv(text)).toStrictEqual(Object.fromEntries(values));
	});

	it('refuses a value that no .env reader would give back, naming the key and not the value', () => {
		expect(() => dotenvText([{ value: 'line one\nsaid "hi"', variable: variable('NOTE') }])).toThrow(
			/^NOTE can't go in a \.env file as it is/,
		);
		expect(() => dotenvText([{ value: String.raw`a\nb'`, variable: variable('PATH_LIKE') }])).toThrow(/PATH_LIKE/);
	});
});
