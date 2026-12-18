// The terminal ship runs in: questions, and shell commands that share it.

import type { Readable } from 'node:stream';

import { confirm, isCancel, select, spinner, text } from '@clack/prompts';
import { spawn } from 'node:child_process';
import { constants } from 'node:os';

import type { Choice } from './context.js';

import { CommandError } from '../lib/errors.js';

/** A question as clack shows it: without the blank line ship puts before it, or the colon after a typed one. */
const clackMessage = (question: string): string => question.trim().replace(/:$/u, '');

/** Asks for a typed answer (clack's text); null when there is no terminal to ask in (CI, test workers). */
export async function askInTerminal(question: string): Promise<string | null> {
	if (!process.stdin.isTTY) {
		return null;
	}

	const answer = await text({ message: clackMessage(question) });
	// Ctrl-C or Esc answers nothing, which matches no confirmation.
	return isCancel(answer) ? '' : answer.trim();
}

/** Asks a yes/no question (clack's confirm), no unless answered yes; no when there is no terminal to ask in. */
export async function confirmInTerminal(question: string): Promise<boolean> {
	const answer = process.stdin.isTTY ? await confirm({ initialValue: false, message: clackMessage(question) }) : false;
	return answer === true;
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

/** The exit code a shell gives a command stopped by `signal`: 128 plus its number. */
export const signalExitCode = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

/** Ctrl-C while a spinner turns: ship stops at once, as it would without one. */
const stopNow = (): void => {
	// eslint-disable-next-line unicorn/no-process-exit -- clack's spinner takes over SIGINT, which would otherwise keep ship running
	process.exit(signalExitCode('SIGINT'));
};

/**
 * Runs `work` while clack's spinner shows `label`, in a terminal; elsewhere
 * (CI, test workers) it only runs it, so logs stay plain.
 */
export async function waitInTerminal<Result>(label: string, work: () => Promise<Result>): Promise<Result> {
	if (!process.stdout.isTTY) {
		return work();
	}

	const spin = spinner({ onCancel: stopNow });
	spin.start(label);
	try {
		const result = await work();
		spin.stop(label);
		return result;
	} catch (error) {
		spin.error(label);
		throw error;
	}
}

/** While a command runs, Ctrl-C reaches it too; its exit ends the wait. */
const waitForCommand = (): void => {
	// Nothing to do: ship carries on once the command stops.
};

/** How much of a command's output is kept, in characters: plenty for its last line. */
const keptOutput = 100_000;

/** Shows what a command prints as it comes, and resolves to the end of it once the command closed its output. */
async function showAndKeep(stream: Readable): Promise<string> {
	stream.setEncoding('utf8');
	return new Promise((resolve) => {
		// eslint-disable-next-line functional/no-let -- grows with each piece the command prints
		let kept = '';
		stream.on('data', (piece: string) => {
			process.stdout.write(piece);
			kept = (kept + piece).slice(-keptOutput);
		});
		stream.on('close', () => {
			resolve(kept);
		});
	});
}

/** How a command ended, and what it printed when that was kept. */
export interface CommandResult {
	readonly exitCode: number;
	readonly output: string;
}

/**
 * Runs a shell command with this terminal. While it runs, ship doesn't die
 * on Ctrl-C: the terminal sends it to the command too, and ship waits for the
 * command to stop so the deploy can say where it stopped. A SIGTERM (a CI
 * job being cancelled) only reaches ship, so ship passes it on. With `keep`,
 * the result has the end of what it printed, which is still shown as it comes.
 */
export async function runInTerminal(
	command: string,
	options: {
		readonly cwd: string;
		readonly env: Readonly<Record<string, string | undefined>>;
		readonly keep?: boolean;
	},
): Promise<CommandResult> {
	const child = spawn(command, {
		cwd: options.cwd,
		env: options.env,
		shell: true,
		stdio: ['inherit', options.keep === true ? 'pipe' : 'inherit', 'inherit'],
	});
	const output = child.stdout === null ? Promise.resolve('') : showAndKeep(child.stdout);
	const exitCode = await new Promise<number>((resolve, reject) => {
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
	return { exitCode, output: await output };
}
