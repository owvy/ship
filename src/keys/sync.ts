import type { EnvValue, EnvVariable, RemoteVariable } from './plugin.js';

import { unique } from '../lib/text.js';

/** What `env sync` would do. */
export interface SyncPlan {
	/** Keys in `update` the source changed after the target got them. */
	readonly changed: readonly string[];
	readonly create: readonly EnvValue[];
	/** Declared variables the target holds but sync won't touch, and why. */
	readonly locked: readonly { readonly key: string; readonly reason: string }[];
	/** Declared variables the source has no value for. */
	readonly missing: readonly EnvVariable[];
	/** Variables the target holds that the config doesn't declare (never deleted). */
	readonly undeclared: readonly string[];
	/** Keys the target got after the source last changed them, so they aren't written again. */
	readonly unchanged: readonly string[];
	readonly update: readonly (EnvValue & { readonly id: string | null })[];
}

/**
 * Compares the source's values with what the target holds; never plans a
 * delete. With `editedAt` (when each key last changed in the source), a key
 * the target got later is left as it is; without it, every key is written.
 */
export function planSync(options: {
	readonly editedAt?: ReadonlyMap<string, Date> | undefined;
	readonly ignore: readonly string[];
	readonly remote: readonly RemoteVariable[];
	readonly values: ReadonlyMap<string, string>;
	readonly variables: readonly EnvVariable[];
}): SyncPlan {
	const { editedAt, ignore, remote, values, variables } = options;
	// Whether the target got `key` after the source last changed it: null when a date is missing.
	const gotItAfter = (key: string, writtenAt: Date | null | undefined): boolean | null => {
		const edited = editedAt?.get(key);
		return edited === undefined || writtenAt === undefined || writtenAt === null
			? null
			: writtenAt.getTime() > edited.getTime();
	};
	const planned = variables.map((variable) => {
		const value = values.get(variable.key) ?? '';
		const held = remote.filter((entry) => entry.key === variable.key);
		const writable = held.find((entry) => entry.lockedBecause === null);
		return { fresh: gotItAfter(variable.key, writable?.writtenAt), held, value, variable, writable };
	});
	const found = planned.filter(({ value }) => value !== '');
	const declared = new Set([...variables.map(({ key }) => key), ...ignore]);
	const onTarget = found.flatMap(({ fresh, value, variable, writable }) =>
		writable === undefined ? [] : { fresh, id: writable.id, value, variable },
	);
	const updated = onTarget.filter(({ fresh }) => fresh !== true);
	return {
		changed: updated.filter(({ fresh }) => fresh === false).map(({ variable }) => variable.key),
		create: found.filter(({ held }) => held.length === 0).map(({ value, variable }) => ({ value, variable })),
		locked: found.flatMap(({ held, variable, writable }) =>
			writable === undefined && held.length > 0 ? { key: variable.key, reason: held[0]?.lockedBecause ?? '' } : [],
		),
		missing: planned.filter(({ value }) => value === '').map(({ variable }) => variable),
		undeclared: unique(remote.map(({ key }) => key).filter((key) => !declared.has(key))),
		unchanged: onTarget.filter(({ fresh }) => fresh === true).map(({ variable }) => variable.key),
		update: updated.map(({ id, value, variable }) => ({ id, value, variable })),
	};
}
