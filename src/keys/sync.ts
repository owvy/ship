import type { EnvValue, EnvVariable, RemoteVariable } from './plugin.js';

import { unique } from '../lib/text.js';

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
	const planned = variables.map((variable) => {
		const value = values.get(variable.key) ?? '';
		const held = remote.filter((entry) => entry.key === variable.key);
		return { held, value, variable, writable: held.find((entry) => entry.lockedBecause === null) };
	});
	const found = planned.filter(({ value }) => value !== '');
	const declared = new Set([...variables.map(({ key }) => key), ...ignore]);
	return {
		create: found.filter(({ held }) => held.length === 0).map(({ value, variable }) => ({ value, variable })),
		locked: found.flatMap(({ held, variable, writable }) =>
			writable === undefined && held.length > 0 ? { key: variable.key, reason: held[0]?.lockedBecause ?? '' } : [],
		),
		missing: planned.filter(({ value }) => value === '').map(({ variable }) => variable),
		undeclared: unique(remote.map(({ key }) => key).filter((key) => !declared.has(key))),
		update: found.flatMap(({ value, variable, writable }) =>
			writable === undefined ? [] : { id: writable.id, value, variable },
		),
	};
}
