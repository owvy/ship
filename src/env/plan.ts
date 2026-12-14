import type { EnvValue, EnvVariable, RemoteVariable } from './plugin.js';

/** What `env sync` would do. */
export interface SyncPlan {
	readonly create: readonly EnvValue[];
	/** Declared variables the target holds but sync won't touch, and why. */
	readonly locked: readonly { readonly key: string; readonly reason: string }[];
	/** Declared variables the source has no value for. */
	readonly missing: readonly EnvVariable[];
	/** Variables the target holds that the config doesn't declare (never deleted). */
	readonly undeclared: readonly string[];
	readonly update: readonly (EnvValue & { readonly id: string | null })[];
}

/** Compares the source's values with what the target holds; never plans a delete. */
export function planSync(options: {
	readonly ignore: readonly string[];
	readonly remote: readonly RemoteVariable[];
	readonly values: ReadonlyMap<string, string>;
	readonly variables: readonly EnvVariable[];
}): SyncPlan {
	const { ignore, remote, values, variables } = options;
	const create: EnvValue[] = [];
	const update: (EnvValue & { id: string | null })[] = [];
	const locked: { key: string; reason: string }[] = [];
	const missing: EnvVariable[] = [];
	for (const variable of variables) {
		const value = values.get(variable.key);
		if (value === undefined || value === '') {
			missing.push(variable);
			continue;
		}

		const held = remote.filter((entry) => entry.key === variable.key);
		const writable = held.find((entry) => entry.lockedBecause === null);
		if (writable !== undefined) {
			update.push({ id: writable.id, value, variable });
		} else if (held.length > 0) {
			locked.push({ key: variable.key, reason: held[0]?.lockedBecause ?? '' });
		} else {
			create.push({ value, variable });
		}
	}

	const declared = new Set([...variables.map(({ key }) => key), ...ignore]);
	const undeclared: string[] = [];
	for (const { key } of remote) {
		if (!declared.has(key) && !undeclared.includes(key)) {
			undeclared.push(key);
		}
	}

	return { create, locked, missing, undeclared, update };
}

/** `.env` text for `values`: one `KEY=value` line each, quoted when needed. */
export function dotenvText(values: readonly EnvValue[]): string {
	const lines = values.map(({ value, variable }) => {
		const plain = /^[\w./:@+-]*$/.test(value);
		const quoted = value.replaceAll(/["\\]/g, String.raw`\$&`).replaceAll('\n', String.raw`\n`);
		return plain ? `${variable.key}=${value}` : `${variable.key}="${quoted}"`;
	});
	return `# Written by owvy-ship env pull. Don't commit it.\n${lines.join('\n')}\n`;
}

/**
 * The variables of a `.env` file: `KEY=value` lines, with an optional
 * `export`, double quotes (with `\\n` escapes) or single quotes (literal);
 * `#` starts a comment outside quotes.
 */
export function parseDotenv(source: string): Map<string, string> {
	const values = new Map<string, string>();
	for (const line of source.split('\n')) {
		const equals = line.indexOf('=');
		const key = line
			.slice(0, Math.max(equals, 0))
			.trim()
			.replace(/^export /, '')
			.trim();
		if (equals === -1 || !/^[a-z_]\w*$/i.test(key)) {
			continue;
		}

		values.set(key, dotenvValue(line.slice(equals + 1).trim()));
	}

	return values;
}

function dotenvValue(raw: string): string {
	const quote = raw[0];
	const end = raw.lastIndexOf(quote ?? '');
	if (quote === '"' && end > 0) {
		return raw.slice(1, end).replaceAll(/\\(["\\n])/g, (_, char: string) => (char === 'n' ? '\n' : char));
	}

	if (quote === "'" && end > 0) {
		return raw.slice(1, end);
	}

	const comment = raw.indexOf(' #');
	return (comment === -1 ? raw : raw.slice(0, comment)).trim();
}
