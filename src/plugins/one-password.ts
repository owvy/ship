import type { EnvSource, EnvVariable, PluginContext } from '../env/plugin.js';

/** Where the values are in 1Password. */
export interface OnePasswordOptions {
	/** The item per environment, by environment key: `{ demo: 'Preview', app: 'Live' }`. */
	readonly items: Readonly<Record<string, string>>;
	/** The item holding `shared` variables, the same in every environment. */
	readonly sharedItem?: string;
	readonly vault: string;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The non-empty fields of an item, as `op item get --format json` prints it, by label. */
function fieldsOf(json: string): Map<string, string> {
	const item: unknown = JSON.parse(json);
	const list: unknown = isRecord(item) ? item['fields'] : undefined;
	const entries: readonly unknown[] = Array.isArray(list) ? list : [];
	const fields = new Map<string, string>();
	for (const field of entries) {
		const label = isRecord(field) ? field['label'] : undefined;
		const value = isRecord(field) ? field['value'] : undefined;
		if (typeof label === 'string' && typeof value === 'string' && value !== '') {
			fields.set(label, value);
		}
	}

	return fields;
}

/**
 * Reads values from 1Password with its CLI (`op`, signed in or with
 * `OP_SERVICE_ACCOUNT_TOKEN`): one item per environment, a field named
 * exactly like each variable, and `shared` variables in `sharedItem`. Each
 * item is read once, and nothing is ever written to 1Password.
 */
export function onePassword(options: OnePasswordOptions): EnvSource {
	const itemFor = (environment: string, variable: EnvVariable): string => {
		const item = variable.shared ? options.sharedItem : options.items[environment];
		if (item === undefined) {
			throw new Error(
				variable.shared
					? `${variable.key} is shared, but onePassword() has no sharedItem.`
					: `onePassword() has no item for "${environment}". Add it to items.`,
			);
		}

		return item;
	};

	return {
		describe: (environment, variable) => `op://${options.vault}/${itemFor(environment, variable)}/${variable.key}`,
		name: '1Password',
		read: async (context: PluginContext, environment, variables) => {
			const names = [...new Set(variables.map((variable) => itemFor(environment, variable)))];
			const items = new Map<string, Map<string, string>>();
			for (const name of names) {
				let json: string;
				try {
					json = await context.exec('op', [
						'item',
						'get',
						name,
						'--vault',
						options.vault,
						'--format',
						'json',
						'--reveal',
					]);
				} catch (error) {
					throw new Error(
						`Could not read "${name}" from the 1Password vault "${options.vault}". Sign in to the op CLI (or set OP_SERVICE_ACCOUNT_TOKEN) and check \`op item list --vault "${options.vault}"\`.`,
						{ cause: error },
					);
				}

				items.set(name, fieldsOf(json));
			}

			const values = new Map<string, string>();
			for (const variable of variables) {
				const value = items.get(itemFor(environment, variable))?.get(variable.key);
				if (value !== undefined) {
					values.set(variable.key, value);
				}
			}

			return values;
		},
	};
}
