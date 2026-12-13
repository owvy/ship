import { CommandError } from './context.js';

/** Flags and the arguments left once they are taken out. */
interface Parsed {
	readonly flags: ReadonlySet<string>;
	readonly positional: readonly string[];
	readonly values: ReadonlyMap<string, string>;
}

/** Splits `--flag`, `--name value` and positional arguments; `valued` lists the flags that take a value. */
export function parseArguments(commandArguments: readonly string[], valued: readonly string[] = []): Parsed {
	const flags = new Set<string>();
	const values = new Map<string, string>();
	const positional: string[] = [];
	for (let index = 0; index < commandArguments.length; index += 1) {
		const argument = commandArguments[index] ?? '';
		if (!argument.startsWith('--')) {
			positional.push(argument);
		} else if (valued.includes(argument)) {
			const value = commandArguments[index + 1];
			if (value === undefined) {
				throw new CommandError(`${argument} needs a value.`);
			}

			values.set(argument, value);
			index += 1;
		} else {
			flags.add(argument);
		}
	}

	return { flags, positional, values };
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
