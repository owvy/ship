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
		return `${variable.key}=${plain ? value : JSON.stringify(value)}`;
	});
	return `# Written by owvy-ship env pull. Don't commit it.\n${lines.join('\n')}\n`;
}
