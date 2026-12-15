import type { EnvValue } from './plugin.js';

import { CommandError } from '../lib/errors.js';

/**
 * `value` as dotenv (Next.js, Vite) and Node's `--env-file` read it back:
 * plain when it is safe, else in single quotes (taken literally), else in
 * double quotes, where `\n` is the only escape both readers know. Null when
 * neither form can hold it.
 */
function quoted(value: string): string | null {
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
			`${variable.key} can't go in a .env file as it is: it has a line break and a quote or backslash, which .env readers change. Read it with your source's own tool instead.`,
		);
	}

	return `${variable.key}=${text}`;
}

/** `.env` text for `values`, as `env pull` writes it. Throws before writing when a value can't be kept exactly. */
export const dotenvText = (values: readonly EnvValue[]): string =>
	`# Written by owvy-ship env pull. Don't commit it.\n${values.map(dotenvLine).join('\n')}\n`;
