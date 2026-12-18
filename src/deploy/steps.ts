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
	readonly action: null | StepCode;
	readonly env: Readonly<Record<string, string>>;
	readonly run: string;
	/** The variable the last line it prints is kept as, for the steps after it. */
	readonly saveAs?: string;
	/** How the step is shown when it runs, when not by its command alone (see `shownStep`). */
	readonly shown?: string;
}

/** A step that failed: its exit code, or null for code that threw. */
export interface FailedStep {
	readonly exitCode: null | number;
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
		action: step.action,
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
		...(step.saveAs !== undefined && { saveAs: step.saveAs }),
	}));

/** Runs a code step: the exit code it resolved to (0 for none), or null when it threw, whose message it prints. */
async function runCode(context: Context, action: StepCode, env: ReadyStep['env']): Promise<null | number> {
	try {
		const exitCode = await action({
			env,
			print: context.print,
			rootDirectory: context.rootDirectory,
			runCommand: context.runCommand,
			waitFor: context.waitFor,
		});
		return exitCode ?? 0;
	} catch (error) {
		context.error(errorText(error));
		return null;
	}
}

/** What steps kept with `saveAs`, by variable. */
export type Saved = Readonly<Record<string, string>>;

/** How a run of steps ended: the one that failed, or null, and what they kept. */
export interface StepsResult {
	readonly failed: FailedStep | null;
	readonly saved: Saved;
}

/** Runs one step with what earlier ones kept; its own `env` wins. Resolves to its exit code and what is kept now. */
async function runStep(
	context: Context,
	step: ReadyStep,
	saved: Saved,
): Promise<{ readonly exitCode: null | number; readonly saved: Saved }> {
	const env = { ...saved, ...step.env };
	if (step.action !== null) {
		return { exitCode: await runCode(context, step.action, env), saved };
	}

	if (step.saveAs === undefined) {
		return { exitCode: await context.runCommand(step.run, env), saved };
	}

	const { exitCode, output } = await context.runAndKeep(step.run, env);
	const lastLine = output.trim().split('\n').at(-1)?.trim() ?? '';
	if (exitCode === 0 && lastLine === '') {
		context.error(`It printed nothing to keep as ${step.saveAs}.`);
		return { exitCode: null, saved };
	}

	return { exitCode, saved: { ...saved, [step.saveAs]: lastLine } };
}

/** Runs `steps` in order, each with what the ones before it kept, and stops at the first that fails. */
export async function runSteps(
	context: Context,
	label: string,
	steps: readonly ReadyStep[],
	given: Saved = {},
): Promise<StepsResult> {
	const run = async (index: number, saved: Saved): Promise<StepsResult> => {
		const step = steps[index];
		if (step === undefined) {
			return { failed: null, saved };
		}

		context.print(`\n==> ${label} ${index + 1}/${steps.length}: ${step.shown ?? step.run}`);
		const ended = await runStep(context, step, saved);
		return ended.exitCode === 0
			? run(index + 1, ended.saved)
			: { failed: { exitCode: ended.exitCode, run: step.run }, saved: ended.saved };
	};

	return run(0, given);
}

/** Whether a person or a cancelled job stopped the step, rather than the step failing by itself. */
export const wasStopped = ({ exitCode }: FailedStep): boolean =>
	exitCode === signalExitCode('SIGINT') || exitCode === signalExitCode('SIGTERM');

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
	a.step.action === b.step.action &&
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
	if (step.exitCode === null) {
		return `\`${step.run}\` failed`;
	}

	if (step.exitCode === signalExitCode('SIGINT')) {
		return `\`${step.run}\` was stopped with Ctrl-C`;
	}

	if (step.exitCode === signalExitCode('SIGTERM')) {
		return `\`${step.run}\` was stopped (SIGTERM)`;
	}

	return `\`${step.run}\` exited with ${step.exitCode}`;
}
