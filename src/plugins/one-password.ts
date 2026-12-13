import type { EnvSource, PluginContext } from '../env/plugin.js';

/** Where an environment's values are in 1Password. */
export interface OnePasswordOptions {
	/** The item holding this environment's values, such as `Live`. */
	readonly item: string;
	/** An item with values every environment shares, such as `Global`; `item` wins over it. */
	readonly sharedItem?: string;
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
 * Reads an environment's values from 1Password with its CLI (`op`, signed
 * in or with `OP_SERVICE_ACCOUNT_TOKEN`): every field of `item` whose label
 * looks like a variable (`API_KEY`), over those of `sharedItem`. Nothing is
 * ever written to 1Password.
 */
export function onePassword(options: OnePasswordOptions): EnvSource {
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

	return {
		describe: () => {
			const own = `op://${options.vault}/${options.item}`;
			return options.sharedItem === undefined ? own : `${own} or op://${options.vault}/${options.sharedItem}`;
		},
		name: '1Password',
		read: async (context) => {
			const shared = options.sharedItem === undefined ? new Map() : await readItem(context, options.sharedItem);
			return new Map([...shared, ...(await readItem(context, options.item))]);
		},
	};
}
