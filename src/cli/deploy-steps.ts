import { secretPrefixes } from '../config-values.js';
import { errorText, type Step } from '../config.js';
import { envFromPrefix } from '../environments.js';
import { readSecret } from '../io.js';
import { CommandError, type Context, signalExitCode } from './context.js';

/** A step whose secret references were read, ready to run. */
export interface ReadyStep {
	readonly env: Readonly<Record<string, string>>;
	readonly run: string;
}

/** A command that exited with something other than 0. */
export interface FailedStep {
	readonly code: number;
	readonly run: string;
}

/** A value to read before the step runs: a secret, or `envFrom:KEY`. */
const isSecret = (value: string): boolean =>
	[...secretPrefixes, envFromPrefix].some((prefix) => value.startsWith(prefix));

/**
 * Reads every secret reference of `steps`, so a missing one stops the run
 * before anything changed. Values never reach the output.
 */
export async function readySteps(
	steps: readonly Step[],
	read: (reference: string) => Promise<string> = readSecret,
): Promise<ReadyStep[]> {
	const ready: ReadyStep[] = [];
	for (const step of steps) {
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(step.env)) {
			try {
				env[name] = isSecret(value) ? await read(value) : value;
			} catch (error) {
				throw new CommandError(`Stopped before anything changed: ${name} for \`${step.run}\`: ${errorText(error)}`, {
					cause: error,
				});
			}
		}

		ready.push({ env, run: step.run });
	}

	return ready;
}

/** Runs `steps` in order and stops at the first that fails, which it returns; null when all passed. */
export async function runSteps(
	context: Context,
	label: string,
	steps: readonly ReadyStep[],
): Promise<FailedStep | null> {
	for (const [index, step] of steps.entries()) {
		context.print(`\n==> ${label} ${index + 1}/${steps.length}: ${step.run}`);
		const code = await context.runCommand(step.run, step.env);
		if (code !== 0) {
			return { code, run: step.run };
		}
	}

	return null;
}

/** The checks of every site in `steps`, each command once, in order. */
export function uniqueSteps(steps: readonly Step[]): Step[] {
	const seen = new Set<string>();
	return steps.filter((step) => {
		const id = JSON.stringify(step);
		if (seen.has(id)) {
			return false;
		}

		seen.add(id);
		return true;
	});
}

/** How a failed step ended, in words: stopped by hand, stopped, or its exit code. */
export function howItEnded(step: FailedStep): string {
	if (step.code === signalExitCode('SIGINT')) {
		return `\`${step.run}\` was stopped with Ctrl-C`;
	}

	if (step.code === signalExitCode('SIGTERM')) {
		return `\`${step.run}\` was stopped (SIGTERM)`;
	}

	return `\`${step.run}\` exited with ${step.code}`;
}
