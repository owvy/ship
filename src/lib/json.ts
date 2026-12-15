/** A parsed JSON object, or any object that isn't an array. */
export type Json = Readonly<Record<string, unknown>>;

/** Whether `value` is an object and not an array. */
export const isRecord = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** `value` when it is a non-empty string, else undefined. */
export const nonEmpty = (value: unknown): string | undefined =>
	typeof value === 'string' && value !== '' ? value : undefined;
