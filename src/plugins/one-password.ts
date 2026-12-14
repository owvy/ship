import type { KeyOptions, PluginContext } from '../env/plugin.js';

import { groupedKeys, type Keys } from '../env/keys.js';

/** Where an app's keys are in 1Password, and which keys. */
export interface OnePasswordOptions<Item extends string, Key extends string, SharedKey extends string> {
	/**
	 * The 1Password account to read, as `op signin --account` takes it (`my`,
	 * `acme.1password.com` or an email). Needed when op knows several accounts;
	 * `OP_ACCOUNT` does the same without a config change.
	 */
	readonly account?: string;
	/** The items an environment can read, such as `['Preview', 'Live']`; an environment picks one: `keys: keys.Live`. */
	readonly items: readonly Item[];
	/** The keys each environment reads from its item. A `required` list names items: `['Live']`. */
	readonly keys: Readonly<Record<Key, KeyOptions<NoInfer<Item>>>>;
	/** Keys with one value for every environment, read from one item, such as `{ item: 'Global', keys: { ... } }`. */
	readonly shared?: {
		readonly item: string;
		readonly keys: Readonly<Record<SharedKey, KeyOptions<NoInfer<Item>>>>;
	};
	readonly vault: string;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** op's own reason, from the last line it wrote to stderr, without its timestamp: `account is not signed in`. */
function opReason(error: unknown): string | null {
	const stderr = isRecord(error) && typeof error['stderr'] === 'string' ? error['stderr'] : '';
	const line = stderr.trim().split('\n').at(-1)?.trim() ?? '';
	const reason = line.replace(/^\[ERROR\]\s+\d{4}\/\d\d\/\d\d\s+[\d:]+\s+/u, '').slice(0, 200);
	return reason === '' ? null : reason;
}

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
 * signed in or with `OP_SERVICE_ACCOUNT_TOKEN`): a key is the field with
 * its name. Each environment reads `keys` from the item it picks
 * (`keys: keys.Live`), and `shared.keys` from the shared item. Only the
 * listed keys are read. Nothing is ever written to 1Password.
 *
 * ```ts
 * const keys = onePasswordKeys({
 *   vault: 'Acme',
 *   items: ['Preview', 'Live'],
 *   keys: { DATABASE_URL: { note: 'Pooled' }, STRIPE_KEY: { required: ['Live'] } },
 *   shared: { item: 'Global', keys: { RESEND_API_KEY: {} } },
 * });
 * ```
 */
export function onePasswordKeys<const Item extends string, Key extends string, SharedKey extends string = never>(
	options: OnePasswordOptions<Item, Key, SharedKey>,
): Keys<Key | SharedKey, Item> {
	const { account, items, shared, vault } = options;
	const accountArguments = account === undefined ? [] : ['--account', account];
	const readItem = async (context: PluginContext, item: string): Promise<Map<string, string>> => {
		try {
			return fieldsOf(
				await context.exec('op', [
					'item',
					'get',
					item,
					'--vault',
					vault,
					...accountArguments,
					'--format',
					'json',
					'--reveal',
				]),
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

			const reason = opReason(error);
			const because = reason === null ? '' : ` (op: ${reason})`;
			const where = account === undefined ? `--vault "${vault}"` : `--vault "${vault}" --account ${account}`;
			throw new Error(
				`Could not read "${item}" from the 1Password vault "${vault}"${because}. Sign in to the op CLI (or set OP_SERVICE_ACCOUNT_TOKEN; with several accounts, set account or OP_ACCOUNT) and check \`op item list ${where}\`.`,
				{ cause: error },
			);
		}
	};

	const places: Partial<Record<Item, string>> = {};
	for (const item of items) {
		places[item] = item;
	}

	return groupedKeys({
		describe: (item: string) => `op://${vault}/${item}`,
		keys: options.keys,
		name: '1Password',
		places,
		read: readItem,
		shared: shared === undefined ? null : { keys: shared.keys, where: shared.item },
	});
}
