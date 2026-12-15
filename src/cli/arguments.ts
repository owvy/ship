import { parseArgs } from 'node:util';

import { CommandError } from '../lib/errors.js';
import { closest } from '../lib/text.js';

/** Flags and the arguments left once they are taken out. */
interface Parsed {
	readonly flags: ReadonlySet<string>;
	readonly positional: readonly string[];
	readonly values: ReadonlyMap<string, string>;
}

/** The flags a command takes: on/off ones such as `--yes`, and ones that take a value such as `--file`. */
interface Flags {
	readonly switches?: readonly string[];
	readonly values?: readonly string[];
}

type Options = Readonly<Record<string, { readonly type: 'boolean' | 'string' }>>;

/** `parseArgs` in strict mode, or null when it refuses the arguments. */
function split(
	commandArguments: readonly string[],
	options: Options,
): { readonly positionals: string[]; readonly values: Readonly<Record<string, unknown>> } | null {
	try {
		const { positionals, values } = parseArgs({
			allowPositionals: true,
			args: [...commandArguments],
			options,
			strict: true,
		});
		return { positionals, values };
	} catch {
		return null;
	}
}

/**
 * Splits a command's arguments with Node's `parseArgs`: `--flag`,
 * `--name value` (or `--name=value`) and positional arguments. A flag the
 * command doesn't take is an error, so a typo never passes unnoticed.
 */
export function parseArguments(commandArguments: readonly string[], accepted: Flags = {}): Parsed {
	const switches = accepted.switches ?? [];
	const valued = accepted.values ?? [];
	const options = Object.fromEntries<{ readonly type: 'boolean' | 'string' }>([
		...switches.map((flag) => [flag.slice(2), { type: 'boolean' }] as const),
		...valued.map((flag) => [flag.slice(2), { type: 'string' }] as const),
	]);
	const parsed = split(commandArguments, options);
	if (parsed === null) {
		throw new CommandError(flagProblem(commandArguments, switches, valued));
	}

	const given = Object.entries(parsed.values);
	return {
		flags: new Set(given.filter(([, value]) => value === true).map(([name]) => `--${name}`)),
		positional: parsed.positionals,
		values: new Map(given.flatMap(([name, value]) => (typeof value === 'string' ? [[`--${name}`, value]] : []))),
	};
}

/** What is wrong with one argument, given the one after it, or null. */
function argumentProblem(
	argument: string,
	next: string | undefined,
	switches: readonly string[],
	valued: readonly string[],
): string | null {
	const [flag = argument] = argument.split('=', 1);
	const hasValue = argument.includes('=');
	if (!hasValue && valued.includes(flag) && (next ?? '-').startsWith('-')) {
		return `${flag} needs a value.`;
	}

	if (hasValue && switches.includes(flag)) {
		return `${flag} takes no value.`;
	}

	const known = [...switches, ...valued];
	if (!flag.startsWith('-') || known.includes(flag)) {
		return null;
	}

	const suggestion = closest(flag, known);
	const hint = suggestion === null ? '' : ` Did you mean ${suggestion}?`;
	const takes = known.length === 0 ? 'This command takes no flags.' : `It takes: ${known.join(', ')}.`;
	return `Unknown flag ${flag}.${hint} ${takes}`;
}

/** Why `parseArgs` refused the arguments, in words that name the flag. */
function flagProblem(
	commandArguments: readonly string[],
	switches: readonly string[],
	valued: readonly string[],
): string {
	const end = commandArguments.indexOf('--');
	const flagged = end === -1 ? commandArguments : commandArguments.slice(0, end);
	const problem = flagged
		.map((argument, index) => argumentProblem(argument, commandArguments[index + 1], switches, valued))
		.find((each) => each !== null);
	return problem ?? `Could not read the arguments: ${commandArguments.join(' ')}`;
}

/**
 * `value` as a git revision (a commit, branch or tag), refused when it
 * starts with `-`, so git can't read it as an option such as `--output=`.
 */
export function revision(value: string, label: string): string {
	if (value === '' || value.startsWith('-')) {
		throw new CommandError(`${label} must be a commit, branch or tag, not "${value}".`);
	}

	return value;
}
