import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';

import type { PluginContext } from '../env/plugin.js';

import { loadConfig, type ShipConfig } from '../config.js';
import { createGit, type Git, readSecret } from '../io.js';
import { type LaunchBrowser, launchChromium } from './browser.js';

/** What a command may use; tests pass their own. */
export interface Context {
	/** Asks for a typed answer; null when there is no terminal to ask in. */
	readonly ask: (question: string) => Promise<string | null>;
	/** Asks a yes/no question; false when there is no terminal to ask in. */
	readonly confirm: (question: string) => Promise<boolean>;
	readonly error: (text: string) => void;
	readonly git: Git;
	readonly launchBrowser: LaunchBrowser;
	readonly loadConfig: () => Promise<ShipConfig>;
	readonly now: () => Date;
	/** What `envFrom` and `envTo` plugins get. */
	readonly plugins: PluginContext;
	/** Where this package is installed, for its skill and templates. */
	readonly packageRoot: string;
	readonly print: (text: string) => void;
	readonly rootDirectory: string;
	/**
	 * Runs a shell command in the repository with this terminal, adding `env`
	 * to its environment; resolves to its exit code.
	 */
	readonly runCommand: (command: string, env?: Readonly<Record<string, string>>) => Promise<number>;
}

/** Thrown for a failure whose message says everything; the CLI prints it and exits 1. */
export class CommandError extends Error {
	override readonly name = 'CommandError';
}

async function askInTerminal(question: string): Promise<string | null> {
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

async function confirmInTerminal(question: string): Promise<boolean> {
	return (await askInTerminal(`${question} [y/N] `))?.toLowerCase() === 'y';
}

const run = promisify(execFile);

/** The real context: this process's terminal and the repository at `rootDirectory`. */
export function processContext(rootDirectory: string, packageRoot: string): Context {
	const git = createGit(rootDirectory);
	return {
		ask: askInTerminal,
		confirm: confirmInTerminal,
		error: (text) => process.stderr.write(`${text}\n`),
		git,
		launchBrowser: launchChromium,
		loadConfig: async () => loadConfig(rootDirectory, async () => git('remote', 'get-url', 'origin')),
		now: () => new Date(),
		packageRoot,
		plugins: {
			exec: async (command, commandArguments) =>
				(await run(command, [...commandArguments], { cwd: rootDirectory, maxBuffer: 10_000_000 })).stdout,
			fetch: globalThis.fetch,
			readSecret,
			rootDirectory,
		},
		print: (text) => process.stdout.write(`${text}\n`),
		rootDirectory,
		runCommand: async (command, env = {}) => runInTerminal(command, { cwd: rootDirectory, env }),
	};
}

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
async function runInTerminal(
	command: string,
	options: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
): Promise<number> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, {
			cwd: options.cwd,
			env: { ...process.env, ...options.env },
			shell: true,
			stdio: 'inherit',
		});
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

/** `https://github.com/owner/name`. */
export const repositoryUrl = (config: ShipConfig): string => `https://github.com/${config.repository}`;
