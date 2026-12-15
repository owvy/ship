// The terminal ship runs in: questions, and shell commands that share it.

import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { createInterface } from 'node:readline/promises';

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
			resolve(code ?? (signal === null ? 1 : signalExitCode(signal)));
		});
	});
}
