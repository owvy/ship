import type { KeyOptions, PluginContext } from '../env/plugin.js';

import { type Keys, makeKeys } from '../env/keys.js';

/** Where the keys are in 1Password. */
export interface OnePasswordOptions {
	/**
	 * The item of each environment, by its key in `ship.environments`, such
	 * as `{ preview: 'Preview', production: 'Live' }`, and `shared`: the
	 * item that keys with `shared: true` come from, such as `'Global'`.
	 */
	readonly items: Readonly<Record<string, string>>;
	readonly vault: string;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** A field label that names an environment variable: `API_KEY`, not `notesPlain` or `password`. */
const variableName = /^[A-Z_][\dA-Z_]*$/;

/** The non-empty variable fields of an item, as `op item get --format json` prints it. */
function fieldsOf(json: string): Map<string, string> {
	let item: unknown;
	try {
		item = JSON.parse(json);
	} catch {
		// JSON.parse's message quotes the text, which holds revealed values.
		throw new Error('op printed something that is not JSON; update the 1Password CLI.');
	}

	const list: unknown = isRecord(item) ? item['fields'] : undefined;
	const entries: readonly unknown[] = Array.isArray(list) ? list : [];
	const fields = new Map<string, string>();
	for (const field of entries) {
		const label = isRecord(field) ? field['label'] : undefined;
		const value = isRecord(field) ? field['value'] : undefined;
		if (typeof value === 'string' && value !== '' && typeof label === 'string' && variableName.test(label)) {
			fields.set(label, value);
		}
	}

	return fields;
}

/**
 * The keys an app uses, kept in 1Password and read with its CLI (`op`,
 * signed in or with `OP_SERVICE_ACCOUNT_TOKEN`). Each environment reads its
 * own item, a field named like the key; a `shared: true` key reads the
 * `shared` item instead. Only the listed keys are read. Nothing is ever
 * written to 1Password.
 *
 * ```ts
 * const keys = onePasswordKeys(
 *   { vault: 'Acme', items: { preview: 'Preview', production: 'Live', shared: 'Global' } },
 *   { DATABASE_URL: { note: 'Pooled' }, RESEND_API_KEY: { shared: true } },
 * );
 * ```
 */
export function onePasswordKeys<Key extends string>(
	options: OnePasswordOptions,
	keys: Readonly<Record<Key, KeyOptions>>,
): Keys<Key> {
	const readItem = async (context: PluginContext, item: string): Promise<Map<string, string>> => {
		try {
			return fieldsOf(
				await context.exec('op', ['item', 'get', item, '--vault', options.vault, '--format', 'json', '--reveal']),
			);
		} catch (error) {
			if (isRecord(error) && error['code'] === 'ENOENT') {
				throw new Error(
					'The 1Password CLI (op) is not installed. Install it (brew install 1password-cli) and sign in.',
					{
						cause: error,
					},
				);
			}

			throw new Error(
				`Could not read "${item}" from the 1Password vault "${options.vault}". Sign in to the op CLI (or set OP_SERVICE_ACCOUNT_TOKEN) and check \`op item list --vault "${options.vault}"\`.`,
				{ cause: error },
			);
		}
	};

	const entries = Object.entries<KeyOptions>(keys);
	const sharedKeys = entries.filter(([, each]) => each.shared === true).map(([key]) => key);
	const itemOf = (environment: string): string | undefined =>
		environment === 'shared' ? undefined : options.items[environment];
	const sharedItem = options.items['shared'];

	return makeKeys({
		describe: (environment) => {
			const own = `op://${options.vault}/${itemOf(environment) ?? '?'}`;
			return sharedItem === undefined || sharedKeys.length === 0
				? own
				: `${own} (shared: op://${options.vault}/${sharedItem})`;
		},
		keys,
		name: '1Password',
		problem: (environment) => {
			if (itemOf(environment) === undefined) {
				return `has no 1Password item. Add it to onePasswordKeys: items: { ${environment}: 'Its item' }`;
			}

			return sharedItem === undefined && sharedKeys.length > 0
				? `has shared keys (${sharedKeys.join(', ')}) but no shared item. Add items: { shared: 'Global' } to onePasswordKeys`
				: null;
		},
		read: async (context, environment) => {
			const own = await readItem(context, itemOf(environment) ?? '');
			const shared =
				sharedItem === undefined || sharedKeys.length === 0
					? new Map<string, string>()
					: await readItem(context, sharedItem);
			const values = new Map<string, string>();
			for (const [key, each] of entries) {
				const value = (each.shared === true ? shared : own).get(key);
				if (value !== undefined) {
					values.set(key, value);
				}
			}

			return values;
		},
	});
}
