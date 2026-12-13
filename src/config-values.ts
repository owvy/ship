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
