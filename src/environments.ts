import * as z from 'zod/mini';

import type { EnvSource, EnvTarget } from './env/plugin.js';

import { configProblem, flag, namedRecord, optionalText, options, text, textList } from './config-values.js';
import { isSource, isTarget } from './env/settings.js';

/** One shell command of a deploy, with the environment variables it gets. */
export interface Step {
	/**
	 * Extra environment variables for this command only. A value starting
	 * with `op://`, `env:` or `cmd:` is a secret reference, read before
	 * anything changes and never printed.
	 */
	readonly env: Readonly<Record<string, string>>;
	/** The shell command, run at the repository root. */
	readonly run: string;
}

/** A step as written in `owvy.config.ts`: a command, or a command with its environment. */
export type StepOption = string | { readonly env?: Readonly<Record<string, string>>; readonly run: string };

/** One place an app deploys to, such as `demo` or `production`, keyed by the name used on the command line. */
export interface Environment {
	/** Commands that check the live environment after the deploy, such as read-only smoke tests. */
	readonly afterDeploy: readonly Step[];
	/** Commands that must pass before anything changes, such as the full test suite. Run after the question. */
	readonly beforeDeploy: readonly Step[];
	/** Whether the person must type the environment's key to go on, instead of answering yes. */
	readonly confirmByTyping: boolean;
	/** Environments deployed first, with the same commit, such as a demo before production. */
	readonly dependsOn: readonly string[];
	/** The commands that deploy it, in order. Empty when it is deployed some other way. */
	readonly deploy: readonly Step[];
	/**
	 * Why it can't be deployed for now, or null when it can. `deploy` refuses
	 * it, and any environment that `dependsOn` it, and prints this reason.
	 */
	readonly disabled: string | null;
	/** Where its environment variables are kept, such as `onePassword({ ... })`, or null. */
	readonly envFrom: EnvSource | null;
	/** Where `owvy-ship env sync` copies its variables, such as `vercel({ ... })`, or null. */
	readonly envTo: EnvTarget | null;
	/** How messages name it: the host of `url`, such as `karamelo.app`, else its key. */
	readonly name: string;
	/** Whether its deploys are posted to the channels in `ship.notify`. */
	readonly notify: boolean;
	/** How to undo a deploy, shown (never run) when `afterDeploy` fails, such as `vercel rollback`. */
	readonly rollbackHint: string | null;
	/** Where it runs, such as `https://karamelo.app`; linked in the Slack post. Null when not set. */
	readonly url: string | null;
}

/** An environment as written in `owvy.config.ts`; every key is optional. */
export interface EnvironmentOptions {
	readonly afterDeploy?: StepOption | readonly StepOption[];
	readonly beforeDeploy?: StepOption | readonly StepOption[];
	readonly confirmByTyping?: boolean;
	readonly dependsOn?: readonly string[];
	readonly deploy?: StepOption | readonly StepOption[] | null;
	/** `true`, or better the reason, to stop deploys for now: `disabled: 'Neon migration until Friday'`. */
	readonly disabled?: boolean | string;
	/** Where its environment variables are kept, such as `onePassword({ vault, item })`. */
	readonly envFrom?: EnvSource;
	/** Where `owvy-ship env sync` copies its variables, such as `vercel({ environment })`. */
	readonly envTo?: EnvTarget;
	readonly notify?: boolean;
	readonly rollbackHint?: string;
	/** Where it runs, such as `https://karamelo.app`. Messages name it by its host. */
	readonly url?: string;
}

const variableName = /^[a-z_]\w*$/i;

/** A step's `env` value that takes a variable from the environment's `envFrom` source: `envFrom:DATABASE_URL_UNPOOLED`. */
export const envFromPrefix = 'envFrom:';

/** Why one step's `envFrom:` values can't be used, or null when they can. */
function envFromProblem(each: Omit<Environment, 'name'>, step: Step): string | null {
	for (const value of Object.values(step.env)) {
		if (!value.startsWith(envFromPrefix)) {
			continue;
		}

		const key = value.slice(envFromPrefix.length);
		if (!variableName.test(key)) {
			return `names "${key}", which is not a variable name`;
		}

		if (each.envFrom === null) {
			return 'reads from envFrom, which this environment does not set';
		}
	}

	return null;
}

/** Checks every `envFrom:` value: only `deploy` and `afterDeploy` may use it, and only with an `envFrom` source. */
function checkEnvFromValues(key: string, each: Omit<Environment, 'name'>): void {
	for (const [index, step] of each.beforeDeploy.entries()) {
		if (Object.values(step.env).some((value) => value.startsWith(envFromPrefix))) {
			throw configProblem(
				['environments', key, 'beforeDeploy', index, 'env'],
				"can't use envFrom: beforeDeploy runs once for the whole deploy. Use op://, env: or cmd: there",
			);
		}
	}

	for (const field of ['deploy', 'afterDeploy'] as const) {
		const fieldSteps = each[field];
		for (const [index, step] of fieldSteps.entries()) {
			const problem = envFromProblem(each, step);
			if (problem !== null) {
				throw configProblem(['environments', key, field, index, 'env'], problem);
			}
		}
	}
}

const stepEnv = namedRecord(variableName, 'is not a valid variable name', text());
const stepObject = options({ env: stepEnv, run: text() }, { notObject: 'must be a command or { run, env }' });
const stringAsRun = z.transform((value: unknown) => (typeof value === 'string' ? { run: value } : value));

/** A command, or `{ run, env }`; a plain string becomes `{ run }`. */
const step = z.pipe(stringAsRun, stepObject);

/** One step or a list of them; left out (or null) is none. */
const steps = z.pipe(
	z.transform((value: unknown): unknown[] => {
		if (value === undefined || value === null) {
			return [];
		}

		return Array.isArray(value) ? value : [value];
	}),
	z.array(step),
);

const trueFalseOrReason = 'must be true, false or the reason';
const reason = z.string().check(z.refine((value) => value.trim() !== '', trueFalseOrReason));
const trueOrReason = z.union([z.boolean(), reason], { error: trueFalseOrReason });

/** `true` (no reason given) or the reason; false and left out are null. */
const disabled = z.pipe(
	z._default(trueOrReason, false),
	z.transform((value) => {
		if (value === false) {
			return null;
		}

		return value === true ? 'no reason given' : value;
	}),
);

const httpUrl = text().check(
	z.refine((value) => /^https?:\/\/[^\s/]+/.test(value), 'must be an http(s) address, such as https://example.com'),
);
const optionalUrl = z._default(z.nullable(httpUrl), null);

/** A plugin object that `guard` recognizes, or null when left out. */
function plugin<Plugin>(guard: (value: unknown) => value is Plugin, example: string): z.ZodMiniType<Plugin | null> {
	const recognized = z.custom<Plugin>(guard, { error: `must be a plugin, such as ${example}` });
	return z._default(z.nullable(recognized), null);
}

const environment = options(
	{
		afterDeploy: steps,
		beforeDeploy: steps,
		confirmByTyping: flag(),
		dependsOn: textList('environment keys'),
		deploy: steps,
		disabled,
		envFrom: plugin(isSource, 'onePassword({ ... })'),
		envTo: plugin(isTarget, 'vercel({ ... })'),
		notify: flag(),
		rollbackHint: optionalText(),
		url: optionalUrl,
	} satisfies Record<keyof EnvironmentOptions, z.core.SomeType>,
	{
		moved: {
			env: 'Where its variables come from is envFrom, such as envFrom: onePassword({ ... }); variables for one command go on that step: { run, env }',
		},
		notObject: "must be an object, such as { deploy: 'npm run deploy' }",
	},
);

/** The `environments` schema: keys are what the command line uses. */
export const environmentsSchema: z.ZodMiniType<Record<string, Omit<Environment, 'name'>>> = namedRecord(
	/^[\w-]+$/,
	'may only use letters, digits, "-" and "_"',
	environment,
);

/**
 * Names each checked environment and checks that `dependsOn` names other
 * environments that depend on nothing themselves.
 */
export function readEnvironments(
	checked: Readonly<Record<string, Omit<Environment, 'name'>>>,
): Record<string, Environment> {
	const environments: Record<string, Environment> = {};
	for (const [key, each] of Object.entries(checked)) {
		const wrong = each.dependsOn.find((other) => other === key || (checked[other]?.dependsOn.length ?? 1) > 0);
		if (wrong !== undefined) {
			throw configProblem(
				['environments', key, 'dependsOn'],
				`names "${wrong}", which must be another environment that depends on nothing`,
			);
		}

		checkEnvFromValues(key, each);
		if (each.envTo !== null && each.envFrom === null) {
			throw configProblem(
				['environments', key, 'envTo'],
				'needs envFrom: the variables it gets come from there, such as envFrom: onePassword({ ... })',
			);
		}

		environments[key] = { ...each, name: each.url === null ? key : new URL(each.url).host };
	}

	return environments;
}
