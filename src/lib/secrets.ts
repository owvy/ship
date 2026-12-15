import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { errorText, lines } from './text.js';

const run = promisify(execFile);

/** Environment variables, such as `process.env`. */
export type Env = Readonly<Record<string, string | undefined>>;

/** How a secret reference may start: 1Password, an environment variable, or a command. */
export const secretPrefixes = ['op://', 'env:', 'cmd:'] as const;

/** Whether `value` is a secret reference rather than plain text. */
export const isSecretReference = (value: string): boolean => secretPrefixes.some((prefix) => value.startsWith(prefix));

/**
 * What tells GitHub Actions to hide `value` in every later log line
 * (`::add-mask::`, one per line), so a command that prints a secret by
 * mistake shows `***`. Elsewhere output goes to your own terminal: nothing.
 */
export const maskCommands = (value: string, env: Env): string =>
	env['GITHUB_ACTIONS'] === 'true'
		? lines(value.replaceAll('\r', ''))
				.filter((line) => line.trim() !== '')
				.map((line) => `::add-mask::${line}\n`)
				.join('')
		: '';

/**
 * A secret by reference: `op://vault/item/field` through the 1Password CLI,
 * `env:NAME` from `env`, or `cmd:<command>`, what a shell command prints
 * (any secret manager's CLI). Never printed or written.
 */
export async function readSecret(reference: string, env: Env): Promise<string> {
	if (reference.startsWith('env:')) {
		const name = reference.slice(4);
		const value = env[name];
		if (value === undefined || value === '') {
			throw new Error(`${name} is not set.`);
		}

		return value;
	}

	const [program, programArguments, failure] = reference.startsWith('cmd:')
		? ['sh', ['-c', reference.slice(4)], `Could not read a secret with \`${reference.slice(4)}\``]
		: ['op', ['read', reference], `Could not read ${reference} from 1Password`];
	try {
		return (await run(program, programArguments, { env })).stdout.trim();
	} catch (error) {
		throw new Error(`${failure}: ${errorText(error)}`, { cause: error });
	}
}
