import type { EnvValue } from './plugin.js';

import { CommandError } from '../lib/errors.js';

/**
 * `value` as dotenv (Next.js, Vite) and Node's `--env-file` read it back:
 * plain when it is safe, else in single quotes, else in double quotes, where
 * `\n` is the only escape both readers know. Null when no form can hold it:
 * Next.js and Vite read `$NAME` as another variable even in single quotes
 * and need `\$`, which Node keeps as it is.
 */
function quoted(value: string): string | null {
	if (value.includes('$')) {
		return null;
	}

	if (/^[\w./:@+-]*$/.test(value)) {
		return value;
	}

	if (!/['\n\r]/.test(value)) {
		return `'${value}'`;
	}

	const escaped = value.replaceAll('\n', String.raw`\n`);
	return /["\\\r]/.test(value) ? null : `"${escaped}"`;
}

function dotenvLine({ value, variable }: EnvValue): string {
	const text = quoted(value);
	if (text === null) {
		throw new CommandError(
			`${variable.key} can't go in a .env file as it is: it has a $, or a line break with a quote or backslash, which .env readers don't all read back the same. Read it with your source's own tool instead.`,
		);
	}

	return `${variable.key}=${text}`;
}

/** `.env` text for `values`, as `env pull` writes it. Throws before writing when a value can't be kept exactly. */
export const dotenvText = (values: readonly EnvValue[]): string =>
	`# Written by owvy-ship env pull. Don't commit it.\n${values.map(dotenvLine).join('\n')}\n`;
