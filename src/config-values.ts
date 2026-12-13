/** Reading the plain values of `owvy.config.ts`, with errors that name the key. */

/** The config file `loadConfig` reads first, at the repository root. */
export const configFileName = 'owvy.config.ts';

/** How a secret reference may start: 1Password, an environment variable, or a command. */
export const secretPrefixes = ['op://', 'env:', 'cmd:'] as const;

export type Json = Readonly<Record<string, unknown>>;

export const isObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

export class ConfigError extends Error {
	override readonly name = 'ConfigError';
}

export function section(source: Json, key: string): Json {
	const value = source[key];
	if (value === undefined) {
		return {};
	}

	if (!isObject(value)) {
		throw new ConfigError(`${configFileName}: "ship.${key}" must be an object.`);
	}

	return value;
}

export function text(source: Json, key: string, where: string, fallback: string): string {
	const value = source[key] ?? fallback;
	if (typeof value !== 'string' || value.trim() === '') {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a non-empty string.`);
	}

	return value;
}

/** A list of non-empty strings; `what` names its items in the error, such as "folders". */
export function textList(value: unknown, where: string, what: string): string[] {
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === '')) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a list of ${what}.`);
	}

	return value.filter((item) => typeof item === 'string');
}

export function count(source: Json, key: string, where: string, fallback: number): number {
	const value = source[key] ?? fallback;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a whole number of at least 1.`);
	}

	return value;
}

export function optionalText(source: Json, key: string, where: string): string | null {
	const value = source[key] ?? null;
	if (value !== null && (typeof value !== 'string' || value.trim() === '')) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a non-empty string or null.`);
	}

	return value;
}

// Option names are plain ASCII, so comparing UTF-16 units is enough here.
function distance(a: string, b: string): number {
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let row = 0; row < a.length; row += 1) {
		const current = [row + 1];
		for (let column = 0; column < b.length; column += 1) {
			const substitution = (previous[column] ?? 0) + (a.charAt(row) === b.charAt(column) ? 0 : 1);
			current.push(Math.min((previous[column + 1] ?? 0) + 1, (current[column] ?? 0) + 1, substitution));
		}

		previous = current;
	}

	return previous.at(-1) ?? 0;
}

/**
 * Refuses a key `source` doesn't know, so a typo such as `beforDeploy`
 * fails loudly instead of skipping the checks it was meant to add.
 */
/** The option closest to a misspelt `word`, when it is near enough to be what was meant. */
export function closest(word: string, options: readonly string[]): string | null {
	const [best] = options.toSorted((a, b) => distance(word, a) - distance(word, b));
	return best !== undefined && distance(word, best) <= 3 ? best : null;
}

export function onlyKnownKeys(source: Json, known: readonly string[], where: string): void {
	const unknown = Object.keys(source).find((key) => !known.includes(key));
	if (unknown === undefined) {
		return;
	}

	const prefix = where === '' ? 'ship' : `ship.${where}`;
	const suggestion = closest(unknown, known);
	const hint = suggestion === null ? '' : ` Did you mean "${suggestion}"?`;
	throw new ConfigError(
		`${configFileName}: "${prefix}.${unknown}" is not an option.${hint} Options: ${known.toSorted((a, b) => a.localeCompare(b)).join(', ')}.`,
	);
}
