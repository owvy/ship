// The terminal ship runs in: questions, and shell commands that share it.

import { isCancel, select } from '@clack/prompts';
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { createInterface } from 'node:readline/promises';

import type { Choice } from './context.js';

import { CommandError } from '../lib/errors.js';

/** Asks for a typed answer; null when there is no terminal to ask in (CI, test workers). */
export async function askInTerminal(question: string): Promise<string | null> {
	if (!process.stdin.isTTY) {
		return null;
	}

	const readline = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return (await readline.question(question)).trim();
	} finally {
		readline.close();
	}
}

/**
 * Asks to pick one of `choices` with the arrow keys (clack's select); null
 * when there is no terminal to ask in. Ctrl-C or Esc stops the command.
 */
export async function chooseInTerminal<Value extends string>(
	question: string,
	choices: readonly Choice<Value>[],
): Promise<Value | null> {
	if (!process.stdin.isTTY) {
		return null;
	}

	const picked = await select<string>({
		message: question,
		options: choices.map(({ hint, label, value }) => ({ label, value, ...(hint !== undefined && { hint }) })),
	});
	if (isCancel(picked)) {
		throw new CommandError('Stopped. Nothing was run.');
	}

	return choices.find(({ value }) => value === picked)?.value ?? null;
}

/** Asks a yes/no question; no when there is no terminal to ask in. */
export const confirmInTerminal = async (question: string): Promise<boolean> =>
	(await askInTerminal(`${question} [y/N] `))?.toLowerCase() === 'y';

/** The exit code a shell gives a command stopped by `signal`: 128 plus its number. */
export const signalExitCode = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

/** While a command runs, Ctrl-C reaches it too; its exit ends the wait. */
const waitForCommand = (): void => {
	// Nothing to do: ship carries on once the command stops.
};

/**
 * Runs a shell command with this terminal. While it runs, ship doesn't die
 * on Ctrl-C: the terminal sends it to the command too, and ship waits for the
 * command to stop so the deploy can say where it stopped. A SIGTERM (a CI
 * job being cancelled) only reaches ship, so ship passes it on.
 */
export async function runInTerminal(
	command: string,
	options: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>> },
): Promise<number> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, { cwd: options.cwd, env: options.env, shell: true, stdio: 'inherit' });
		const passOn = (): void => {
			child.kill('SIGTERM');
		};

		process.on('SIGINT', waitForCommand);
		process.on('SIGTERM', passOn);
		const done = (): void => {
			process.off('SIGINT', waitForCommand);
			process.off('SIGTERM', passOn);
		};

		child.on('error', (error) => {
			done();
			reject(error);
		});
		child.on('exit', (code, signal) => {
			done();
			resolve(signal === null ? (code ?? 1) : signalExitCode(signal));
		});
	});
}
