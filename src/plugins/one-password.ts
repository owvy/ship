import type { KeyOptions, PluginContext } from '../keys/plugin.js';

import { groupedKeys, type Keys } from '../keys/keys.js';
import { isRecord } from '../lib/json.js';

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

/** op's own reason, from the last line it wrote to stderr, without its timestamp: `account is not signed in`. */
function opReason(error: unknown): string | null {
	const stderr = isRecord(error) && typeof error['stderr'] === 'string' ? error['stderr'] : '';
	const line = stderr.trim().split('\n').at(-1)?.trim() ?? '';
	const reason = line.replace(/^\[ERROR\]\s+\d{4}\/\d\d\/\d\d\s+[\d:]+\s+/u, '').slice(0, 200);
	return reason === '' ? null : reason;
}

/** A field label that names an environment variable: `API_KEY`, not `notesPlain` or `password`. */
const variableName = /^[A-Z_][\dA-Z_]*$/;

/** The parsed `op item get --format json` output; its text is never put in an error, since it holds revealed values. */
function parseItem(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch {
		throw new Error('op printed something that is not JSON; update the 1Password CLI.');
	}
}

/** The variable fields of an item, as `op item get --format json` prints it; empty ones are left out later. */
function fieldsOf(json: string): Map<string, string> {
	const item = parseItem(json);
	const list: unknown = isRecord(item) ? item['fields'] : undefined;
	const fields: readonly unknown[] = Array.isArray(list) ? list : [];
	return new Map(
		fields
			.filter(isRecord)
			.flatMap(({ label, value }) =>
				typeof value === 'string' && typeof label === 'string' && variableName.test(label)
					? [[label, value] as const]
					: [],
			),
	);
}

/**
 * When the item titled (or with the id) `item` was last edited, from
 * `op item list --format json`; null when op lists it more than once or
 * without a date.
 */
function lastEditedOf(json: string, item: string): Date | null {
	const list = parseItem(json);
	const matching = (Array.isArray(list) ? list : [])
		.filter(isRecord)
		.filter(({ id, title }) => title === item || id === item);
	const [only, ...others] = matching;
	const updated: unknown = only !== undefined && others.length === 0 ? only['updated_at'] : undefined;
	const date = typeof updated === 'string' ? new Date(updated) : null;
	return date === null || Number.isNaN(date.getTime()) ? null : date;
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
	// Only op's own failure gets the sign-in advice; what it printed is parsed after.
	const runOp = async (
		context: PluginContext,
		item: string,
		command: readonly string[],
		reveal: readonly string[] = [],
	): Promise<string> => {
		try {
			return await context.exec('op', [
				'item',
				...command,
				'--vault',
				vault,
				...accountArguments,
				'--format',
				'json',
				...reveal,
			]);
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

	return groupedKeys({
		describe: (item: string) => `op://${vault}/${item}`,
		keys: options.keys,
		name: '1Password',
		// `op item list` holds no values, only each item's title and when it was last edited.
		lastEdited: async (context, item) => lastEditedOf(await runOp(context, item, ['list']), item),
		places: items,
		read: async (context, item) => fieldsOf(await runOp(context, item, ['get', item], ['--reveal'])),
		shared: shared === undefined ? null : { keys: shared.keys, place: shared.item },
	});
}
