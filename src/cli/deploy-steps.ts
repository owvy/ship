import { secretPrefixes } from '../config-values.js';
import { errorText, type Step, type StepValue } from '../config.js';
import { isKeyReference, type KeyReference } from '../env/keys.js';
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

/** How a step's values are read: secret references, and keys (none by default). */
export interface StepReaders {
	readonly key: (reference: KeyReference) => string;
	readonly secret: (reference: string) => Promise<string>;
}

const defaultReaders: StepReaders = {
	key: (reference) => {
		throw new Error(`keys.${reference.key} can't be read here.`);
	},
	secret: readSecret,
};

/** A step's value as the command gets it: a key's value, a secret's, or the text. */
async function readValue(value: StepValue, readers: StepReaders): Promise<string> {
	if (isKeyReference(value)) {
		return readers.key(value);
	}

	return secretPrefixes.some((prefix) => value.startsWith(prefix)) ? readers.secret(value) : value;
}

/**
 * Reads every secret reference and key of `steps`, so a missing one stops
 * the run before anything changed. Values never reach the output.
 */
export async function readySteps(steps: readonly Step[], readers: StepReaders = defaultReaders): Promise<ReadyStep[]> {
	const ready: ReadyStep[] = [];
	for (const step of steps) {
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(step.env)) {
			try {
				env[name] = await readValue(value, readers);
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
