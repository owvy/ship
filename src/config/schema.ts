/**
 * The building blocks for checking `ship.config.ts`, on zod/mini, with
 * errors that name the key: `ship.config.ts: "media.maxFiles" must be
 * a whole number of at least 1.`
 */

import * as z from 'zod/mini';

import { isSecretReference, secretPrefixes } from '../lib/secrets.js';
import { closest } from '../lib/text.js';

/** The config file `loadConfig` reads first, at the repository root. */
export const configFileName = 'ship.config.ts';

/** A mistake in `ship.config.ts`, with words that say where it is. */
export class ConfigError extends Error {
	override readonly name = 'ConfigError';
}

const nonEmpty = 'must be a non-empty string';

/** A string with something in it. */
export const text = (): z.ZodMiniType<string> =>
	z.string({ error: nonEmpty }).check(z.refine((value) => value.trim() !== '', nonEmpty));

/** Text that may be left out; null when it is. */
export const optionalText = (): z.ZodMiniType<string | null> => z._default(z.nullable(text()), null);

/** Text, or `fallback` when left out. */
export const textOr = (fallback: string): z.ZodMiniType<string> => z._default(text(), fallback);

/** `op://…`, `env:NAME` or `cmd:<command>`: where a secret is read from. */
export const secretReference = (): z.ZodMiniType<string> =>
	text().check(z.refine(isSecretReference, `must start with ${secretPrefixes.join(', ')}`));

/** `true` or `false`, and `fallback` when left out. */
export const flag = (fallback = false): z.ZodMiniType<boolean> =>
	z._default(z.boolean({ error: 'must be true or false' }), fallback);

/** A list of non-empty strings, empty when left out; `what` names its items, such as "paths". */
export const textList = (what: string): z.ZodMiniType<string[]> =>
	z._default(z.array(text(), { error: `must be a list of ${what}` }), []);

/**
 * An object that refuses a key it doesn't know, so a typo such as
 * `beforDeploy` fails loudly instead of skipping the checks it was meant to
 * add. `notObject` is the error when the value isn't an object at all, and
 * `moved` explains keys that people may write but that live elsewhere.
 */
export function options<Shape extends z.core.$ZodLooseShape>(
	shape: Shape,
	{
		moved = {},
		notObject = 'must be an object',
	}: { readonly moved?: Readonly<Record<string, string>>; readonly notObject?: string } = {},
): z.ZodMiniObject<Shape, z.core.$strict> {
	const known = Object.keys(shape).toSorted((a, b) => a.localeCompare(b));
	return z.strictObject(shape, {
		error: (issue) => {
			if (issue.code === 'unrecognized_keys') {
				const [key = ''] = issue.keys;
				if (Object.hasOwn(moved, key)) {
					return `is not an option. ${moved[key] ?? ''}`;
				}

				const suggestion = closest(key, known);
				const hint = suggestion === null ? '' : ` Did you mean "${suggestion}"?`;
				return `is not an option.${hint} Options: ${known.join(', ')}`;
			}

			return notObject;
		},
	});
}

const emptyWhenLeftOut = z.transform((value: unknown) => value ?? {});

/** A group of options that may be left out as a whole: every key then takes its default. */
export const group = <Shape extends z.core.$ZodLooseShape>(
	shape: Shape,
): z.ZodMiniType<z.output<z.ZodMiniObject<Shape, z.core.$strict>>> => z.pipe(emptyWhenLeftOut, options(shape));

/** A record keyed by names matching `key`; `keyRule` says what a name may be. */
export const namedRecord = <Value extends z.core.SomeType>(
	key: RegExp,
	keyRule: string,
	value: Value,
): z.ZodMiniType<Record<string, z.output<Value>>> => {
	const name = z.string().check(z.regex(key, keyRule));
	return z._default(z.record(name, value), {});
};

/** Where a value sits in the config, such as `environments.app.deploy[0]`. */
function where(path: readonly PropertyKey[]): string {
	return path.reduce<string>((joined, part) => {
		if (typeof part === 'number') {
			return `${joined}[${String(part)}]`;
		}

		return joined === '' ? String(part) : `${joined}.${String(part)}`;
	}, '');
}

/** One line per problem, naming where it is. */
function problemLine(issue: z.core.$ZodIssue, prefix: readonly PropertyKey[]): string {
	if (issue.code === 'unrecognized_keys') {
		return `${configFileName}: "${where([...prefix, ...issue.path, issue.keys[0] ?? ''])}" ${issue.message}.`;
	}

	const message = issue.code === 'invalid_key' ? (issue.issues[0]?.message ?? issue.message) : issue.message;
	const at = where([...prefix, ...issue.path]);
	return at === '' ? `${configFileName}: the config ${message}.` : `${configFileName}: "${at}" ${message}.`;
}

/** The words for a problem no schema has its own words for. */
function fallbackMessage(issue: z.core.$ZodRawIssue): string {
	return issue.code === 'invalid_type' ? `must be ${issue.expected}` : 'is not valid';
}

/**
 * `value` checked by `schema`, or a ConfigError naming each problem and
 * where it is; `prefix` is where `value` sits in the config.
 */
export function parseWith<Output>(
	schema: z.ZodMiniType<Output>,
	value: unknown,
	prefix: readonly PropertyKey[] = [],
): Output {
	const result = schema.safeParse(value, { error: fallbackMessage });
	if (result.success) {
		return result.data;
	}

	throw new ConfigError(result.error.issues.map((issue) => problemLine(issue, prefix)).join('\n'));
}

/** An error saying what is wrong at `path`, in the same words as a schema's. */
export const configProblem = (path: readonly PropertyKey[], message: string): ConfigError =>
	new ConfigError(`${configFileName}: "${where(path)}" ${message}.`);
