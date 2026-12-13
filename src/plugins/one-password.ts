import type { EnvSource, PluginContext } from '../env/plugin.js';

/** Where the values are in 1Password. */
export interface OnePasswordOptions {
	/** The item per environment key, such as `{ demo: 'Preview', production: 'Live' }`. Default: the key itself. */
	readonly items?: Readonly<Record<string, string>>;
	/** An item with values for every environment; an environment's own item wins over it. */
	readonly sharedItem?: string;
	readonly vault: string;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** A field label that names an environment variable: `API_KEY`, not `notesPlain` or `password`. */
const variableName = /^[A-Z_][\dA-Z_]*$/;

/** The non-empty variable fields of an item, as `op item get --format json` prints it. */
function fieldsOf(json: string): Map<string, string> {
	const item: unknown = JSON.parse(json);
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
 * Reads values from 1Password with its CLI (`op`, signed in or with
 * `OP_SERVICE_ACCOUNT_TOKEN`): every field of the environment's item whose
 * label looks like a variable (`API_KEY`), over those of `sharedItem`.
 * Nothing is ever written to 1Password.
 */
export function onePassword(options: OnePasswordOptions): EnvSource {
	const itemFor = (environment: string): string => options.items?.[environment] ?? environment;
	const readItem = async (context: PluginContext, item: string): Promise<Map<string, string>> => {
		try {
			return fieldsOf(
				await context.exec('op', ['item', 'get', item, '--vault', options.vault, '--format', 'json', '--reveal']),
			);
		} catch (error) {
			throw new Error(
				`Could not read "${item}" from the 1Password vault "${options.vault}". Sign in to the op CLI (or set OP_SERVICE_ACCOUNT_TOKEN) and check \`op item list --vault "${options.vault}"\`.`,
				{ cause: error },
			);
		}
	};

	return {
		describe: (environment) => {
			const own = `op://${options.vault}/${itemFor(environment)}`;
			return options.sharedItem === undefined ? own : `${own} or op://${options.vault}/${options.sharedItem}`;
		},
		name: '1Password',
		read: async (context, environment) => {
			const shared = options.sharedItem === undefined ? new Map() : await readItem(context, options.sharedItem);
			return new Map([...shared, ...(await readItem(context, itemFor(environment)))]);
		},
	};
}
