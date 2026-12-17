import type { Context } from '../cli/context.js';
import type { Step, StepCode, StepValue } from '../config/config.js';

import { signalExitCode } from '../cli/terminal.js';
import { isKeyReference, type KeyReference } from '../keys/keys.js';
import { CommandError } from '../lib/errors.js';
import { inOrder } from '../lib/in-order.js';
import { isSecretReference } from '../lib/secrets.js';
import { errorText } from '../lib/text.js';

/** A step whose secret references were read, ready to run. */
export interface ReadyStep {
	readonly code: null | StepCode;
	readonly env: Readonly<Record<string, string>>;
	readonly run: string;
	/** How the step is shown when it runs, when not by its command alone (see `shownStep`). */
	readonly shown?: string;
}

/** A step that failed: a command that exited with something other than 0, or code that threw (null). */
export interface FailedStep {
	readonly code: null | number;
	readonly run: string;
}

/** How a step's values are read: secret references, and the environment's keys. */
export interface StepReaders {
	readonly key: (reference: KeyReference) => string;
	readonly secret: (reference: string) => Promise<string>;
}

/** A step's value as the command gets it: a key's value, a secret's, or the text. */
async function readValue(value: StepValue, readers: StepReaders): Promise<string> {
	if (isKeyReference(value)) {
		return readers.key(value);
	}

	return isSecretReference(value) ? readers.secret(value) : value;
}

/**
 * Reads every secret reference and key of `steps`, so a missing one stops
 * the run before anything changed. Values never reach the output.
 */
export const readySteps = async (steps: readonly Step[], readers: StepReaders): Promise<ReadyStep[]> =>
	inOrder(steps, async (step) => ({
		code: step.code,
		env: Object.fromEntries(
			await inOrder(Object.entries(step.env), async ([name, value]) => {
				try {
					return [name, await readValue(value, readers)] as const;
				} catch (error) {
					throw new CommandError(`Stopped before anything changed: ${name} for \`${step.run}\`: ${errorText(error)}`, {
						cause: error,
					});
				}
			}),
		),
		run: step.run,
	}));

/** Runs a code step: 0 when it finished, null when it threw, whose message it prints. */
async function runCode(context: Context, code: StepCode, env: ReadyStep['env']): Promise<0 | null> {
	try {
		await code({
			env,
			print: context.print,
			rootDirectory: context.rootDirectory,
			runCommand: context.runCommand,
			waitFor: context.waitFor,
		});
		return 0;
	} catch (error) {
		context.error(errorText(error));
		return null;
	}
}

/** Runs `steps` in order and stops at the first that fails, which it returns; null when all passed. */
export async function runSteps(
	context: Context,
	label: string,
	steps: readonly ReadyStep[],
): Promise<FailedStep | null> {
	for (const [index, step] of steps.entries()) {
		context.print(`\n==> ${label} ${index + 1}/${steps.length}: ${step.shown ?? step.run}`);
		const code =
			step.code === null ? await context.runCommand(step.run, step.env) : await runCode(context, step.code, step.env);
		if (code !== 0) {
			return { code, run: step.run };
		}
	}

	return null;
}

/** A step and the environment it belongs to, whose keys it reads. */
export interface EnvironmentStep {
	readonly environment: string;
	/** The environment's name as people read it, such as its site. */
	readonly site: string;
	readonly step: Step;
}

const readsKeys = (step: Step): boolean => Object.values(step.env).some((value) => isKeyReference(value));

/**
 * A `beforeDeploy` step as it is shown: its command, and the site whose keys
 * it reads, since two sites often run the same command with their own keys.
 */
export const shownStep = ({ site, step }: EnvironmentStep): string =>
	readsKeys(step) ? `${step.run} (for ${site})` : step.run;

/** Whether two steps are the same: the same command or code, and env; from the same environment when they read keys. */
const sameStep = (a: EnvironmentStep, b: EnvironmentStep): boolean =>
	a.step.code === b.step.code &&
	JSON.stringify(a.step) === JSON.stringify(b.step) &&
	(!readsKeys(a.step) || a.environment === b.environment);

/**
 * `steps` with each command (and its env) once, in order: environments may
 * share their checks, such as `npm test`. A step that reads keys reads its
 * own environment's, so it is only ever merged with the same step of the
 * same environment.
 */
export const uniqueSteps = (steps: readonly EnvironmentStep[]): EnvironmentStep[] =>
	steps.filter((each, index) => steps.findIndex((other) => sameStep(other, each)) === index);

/** How a failed step ended, in words: code that failed, stopped by hand, stopped, or its exit code. */
export function howItEnded(step: FailedStep): string {
	if (step.code === null) {
		return `\`${step.run}\` failed`;
	}

	if (step.code === signalExitCode('SIGINT')) {
		return `\`${step.run}\` was stopped with Ctrl-C`;
	}

	if (step.code === signalExitCode('SIGTERM')) {
		return `\`${step.run}\` was stopped (SIGTERM)`;
	}

	return `\`${step.run}\` exited with ${step.code}`;
}
