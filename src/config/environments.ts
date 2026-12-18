import * as z from 'zod/mini';

import type { EnvTarget, KeySource } from '../keys/plugin.js';

import {
	type CheckedKey,
	checkKeys,
	isKeyPlace,
	isKeyReference,
	isTarget,
	type KeyPlace,
	type KeyReference,
	placeSource,
	referenceSource,
} from '../keys/keys.js';
import { unique } from '../lib/text.js';
import { isReporter, type Reporter } from '../release/reporter.js';
import { configProblem, flag, namedRecord, optionalText, options, text, textList } from './schema.js';

/**
 * A value of a step's `env`: text, a secret reference (`op://`, `env:`,
 * `cmd:`), or one of the environment's keys, such as `keys.DATABASE_URL`.
 */
export type StepValue = KeyReference | string;

/** What a code step gets: its `env` with every value read, and ways to print and run commands. */
export interface StepContext {
	/** The step's `env`, each secret and key read. Never print a value. */
	readonly env: Readonly<Record<string, string>>;
	readonly print: (text: string) => void;
	/** The repository root, where commands run. */
	readonly rootDirectory: string;
	/** Runs a shell command at the repository root, adding `env` to its environment; resolves to its exit code. */
	readonly runCommand: (command: string, env?: Readonly<Record<string, string>>) => Promise<number>;
	/** Runs `work` while a spinner shows `label` in a terminal; elsewhere it only runs it. */
	readonly waitFor: <Result>(label: string, work: () => Promise<Result>) => Promise<Result>;
}

/**
 * A code step's work. Throwing stops the deploy with the error's message; so
 * does resolving to a number other than 0, read as a command's exit code, so
 * a step can end with `return step.runCommand(...)`.
 */
// eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- an async function that returns nothing is a step too
export type StepCode = (step: StepContext) => Promise<number | void>;

/** One step of a deploy: a shell command, or code, with the environment variables it gets. */
export interface Step {
	/** For a code step, what runs in place of a command; null for a shell command. */
	readonly action: null | StepCode;
	/** The shell commands it runs: the command itself, or what a code step says it runs. */
	readonly commands: readonly string[];
	/**
	 * Extra environment variables for this step only. A secret reference
	 * or a key is read before anything changes and never printed.
	 */
	readonly env: Readonly<Record<string, StepValue>>;
	/** The shell command, run at the repository root; for a code step, its name. */
	readonly run: string;
	/** The variable the last line it prints is kept as, for the steps after it. */
	readonly saveAs?: string;
}

/**
 * A step as written in `ship.config.ts`: a command, a command with its
 * environment, or code with a name, such as a plugin's step.
 */
export type StepOption =
	| string
	| {
			/**
			 * The shell commands the code runs, if any. Ship checks them as it
			 * checks a command step, such as being signed in to its tool.
			 */
			readonly commands?: readonly string[];
			readonly env?: Readonly<Record<string, StepValue>>;
			readonly name: string;
			readonly run: StepCode;
	  }
	| {
			readonly env?: Readonly<Record<string, StepValue>>;
			readonly run: string;
			/**
			 * In `deploy` only: keeps the last line the command prints, such as
			 * the address of what it deployed, as this environment variable for
			 * the steps after it, `afterDeploy` included.
			 */
			readonly saveAs?: string;
	  };

/**
 * What `deploy` writes to `syncKeysTo` before the deploy commands: the keys
 * changed in the source since the target got them, every key, or none (keys
 * are then synced only with `owvy-ship env sync`).
 */
type DeployKeySync = 'all' | 'changed' | 'never';

/** An environment's keys: where they are kept, the place it reads, and how each key behaves. */
export interface EnvironmentKeys {
	readonly keys: readonly CheckedKey[];
	/** The place it reads, such as the 1Password item `Live`. */
	readonly place: string;
	readonly source: KeySource;
}

/** One place an app deploys to, such as `demo` or `production`, keyed by the name used on the command line. */
export interface Environment {
	/** Commands that check the live environment after the deploy, such as read-only smoke tests. */
	readonly afterDeploy: readonly Step[];
	/**
	 * Whether it deploys from any branch, such as a preview of a pull request.
	 * Otherwise `deploy` needs the default branch, matching origin.
	 */
	readonly anyBranch: boolean;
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
	/** Its keys, such as `onePasswordKeys({ ... }, { ... })`, or null. */
	readonly keys: EnvironmentKeys | null;
	/** How messages name it: the host of `url`, such as `karamelo.app`, else its key. */
	readonly name: string;
	/** Where its deploys are reported, such as `[slack({ channel: '#release' })]`; empty for nowhere. */
	readonly reportTo: readonly Reporter[];
	/** Commands `owvy-ship rollback` runs to put an earlier deploy back. Empty when it can't. Never run by a deploy. */
	readonly rollback: readonly Step[];
	/** How to undo a deploy, shown (never run) when `afterDeploy` fails, such as `vercel rollback`. */
	readonly rollbackHint: string | null;
	/** Which keys `deploy` writes to `syncKeysTo`; `env sync` always writes them all. */
	readonly syncKeysOnDeploy: DeployKeySync;
	/** Where `deploy` and `env sync` copy its keys, such as `vercel({ ... })`, or null. */
	readonly syncKeysTo: EnvTarget | null;
	/** Where it runs, such as `https://karamelo.app`; linked in the Slack post. Null when not set. */
	readonly url: string | null;
}

/** An environment as written in `ship.config.ts`; every key is optional. */
export interface EnvironmentOptions {
	readonly afterDeploy?: StepOption | readonly StepOption[];
	/** `true` to deploy from whatever branch is checked out, such as a preview. Production should leave it out. */
	readonly anyBranch?: boolean;
	readonly beforeDeploy?: StepOption | readonly StepOption[];
	readonly confirmByTyping?: boolean;
	readonly dependsOn?: readonly string[];
	readonly deploy?: StepOption | readonly StepOption[] | null;
	/** `true`, or better the reason, to stop deploys for now: `disabled: 'Neon migration until Friday'`. */
	readonly disabled?: boolean | string;
	/** The keys of the place it reads, such as `keys.Live` from `onePasswordKeys({ ... })`. */
	readonly keys?: KeyPlace;
	/**
	 * Where its deploys are reported, such as
	 * `[slack({ channel: '#release' }), githubDeployments(), pullRequestComments()]`
	 * from `@owvy/ship/plugins`. A reporter never fails a deploy.
	 */
	readonly reportTo?: readonly Reporter[];
	/**
	 * Commands that put an earlier deploy back, run only by `owvy-ship
	 * rollback`, such as `'vercel promote "$DEPLOYMENT_URL"'`. They get what
	 * that deploy kept with `saveAs`, and its commit as `SHIP_COMMIT`.
	 */
	readonly rollback?: StepOption | readonly StepOption[];
	readonly rollbackHint?: string;
	/**
	 * Which keys `deploy` writes to `syncKeysTo`: `'changed'` (the default) the
	 * ones changed since the target got them, `'all'` every key, so the source
	 * always wins, `'never'` none, for keys synced only with `env sync`.
	 */
	readonly syncKeysOnDeploy?: DeployKeySync;
	/** Where `deploy` and `env sync` copy its keys, such as `vercel({ environment })`. */
	readonly syncKeysTo?: EnvTarget;
	/** Where it runs, such as `https://karamelo.app`. Messages name it by its host. */
	readonly url?: string;
}

const variableName = /^[a-z_]\w*$/i;

/** Why one step's keys can't be used, or null when they can. */
function keyProblem(keys: KeyPlace | null, step: { readonly env: Readonly<Record<string, StepValue>> }): string | null {
	const references = Object.values(step.env).filter((value) => isKeyReference(value));
	const [first] = references;
	if (first === undefined) {
		return null;
	}

	if (keys === null) {
		return `reads keys.${first.key}, but this environment has no keys`;
	}

	const foreign = references.find((reference) => referenceSource(reference) !== placeSource(keys));
	return foreign === undefined ? null : `reads keys.${foreign.key} from other keys than this environment's`;
}

/** Checks what each step needs beyond its schema: it reads only this environment's keys, and `saveAs` is in `deploy`. */
function checkSteps(key: string, each: CheckedEnvironment): void {
	for (const field of ['beforeDeploy', 'deploy', 'afterDeploy', 'rollback'] as const) {
		const fieldSteps = each[field];
		for (const [index, step] of fieldSteps.entries()) {
			const problem = keyProblem(each.keys, step);
			if (problem !== null) {
				throw configProblem(['environments', key, field, index, 'env'], problem);
			}

			if (field !== 'deploy' && step.saveAs !== undefined) {
				throw configProblem(['environments', key, field, index, 'saveAs'], 'is only for a step in deploy');
			}
		}
	}
}

const stepValue = z.union([text(), z.custom<KeyReference>(isKeyReference)], {
	error: 'must be text, a secret reference or a key, such as keys.DATABASE_URL',
});
const stepEnv = namedRecord(
	variableName,
	{ example: "{ DATABASE_URL: 'op://Acme/Live/DATABASE_URL' }", keyRule: 'is not a valid variable name' },
	stepValue,
);
const stepCode = z.custom<StepCode>((value) => typeof value === 'function');
const stepCommands = z.array(text(), { error: 'must be a list of shell commands' });
const savedName = text().check(z.regex(variableName, 'is not a valid variable name'));
const stepObject = options(
	{
		commands: z._default(z.nullable(stepCommands), null),
		env: stepEnv,
		name: optionalText(),
		run: z.union([text(), stepCode], { error: 'must be a command or an async function' }),
		saveAs: z._default(z.nullable(savedName), null),
	},
	{ notObject: 'must be a command, { run, env } or { name, run: async (step) => {}, env }' },
);
const stringAsRun = z.transform((value: unknown) => (typeof value === 'string' ? { run: value } : value));

interface StepProblem {
	readonly message: string;
	readonly option: string;
}

const onlyForCode = 'is only for a step whose run is code';

/** The step as ship runs it, or what is wrong with it: a code step needs a name, and only it has one, or `commands`. */
function builtStep({ commands, env, name, run, saveAs }: z.output<typeof stepObject>): Step | StepProblem {
	if (typeof run !== 'string') {
		if (saveAs !== null) {
			return { message: 'is only for a step whose run is a command', option: 'saveAs' };
		}

		return name === null
			? { message: 'is needed when run is code, to show the step', option: 'name' }
			: { action: run, commands: commands ?? [], env, run: name };
	}

	if (name !== null) {
		return { message: onlyForCode, option: 'name' };
	}

	return commands === null
		? { action: null, commands: [run], env, run, ...(saveAs !== null && { saveAs }) }
		: { message: onlyForCode, option: 'commands' };
}

/** A command, `{ run, env }`, or code: `{ name, run: async (step) => {}, env, commands }`. A code step needs a name to show. */
const step = z.pipe(
	z.pipe(stringAsRun, stepObject),
	z.transform((value, context): Step => {
		const built = builtStep(value);
		if ('message' in built) {
			// eslint-disable-next-line functional/immutable-data -- how a zod transform reports a problem
			context.issues.push({ code: 'custom', input: value, message: built.message, path: [built.option] });
			return z.NEVER;
		}

		return built;
	}),
);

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
	z.refine((value) => /^https?:\/\/[^\s/]/.test(value), 'must be an http(s) address, such as https://example.com'),
);
const optionalUrl = z._default(z.nullable(httpUrl), null);

const keyPlace = z.custom<KeyPlace>(isKeyPlace, { error: 'must be the keys of one place, such as keys.Live' });

const reporter = z.custom<Reporter>(isReporter, {
	error: "must be a reporter, such as slack({ channel: '#release' })",
});
const reporters = z.array(reporter, { error: "must be a list of reporters, such as [slack({ channel: '#release' })]" });

/** A plugin object that `guard` recognizes, or null when left out. */
function plugin<Plugin>(guard: (value: unknown) => value is Plugin, example: string): z.ZodMiniType<Plugin | null> {
	const recognized = z.custom<Plugin>(guard, { error: `must be a plugin, such as ${example}` });
	return z._default(z.nullable(recognized), null);
}

const environment = options(
	{
		afterDeploy: steps,
		anyBranch: flag(),
		beforeDeploy: steps,
		confirmByTyping: flag(),
		dependsOn: textList('environment keys'),
		deploy: steps,
		disabled,
		keys: z._default(z.nullable(keyPlace), null),
		reportTo: z._default(reporters, []),
		rollback: steps,
		rollbackHint: optionalText(),
		syncKeysOnDeploy: z._default(
			z.enum(['changed', 'all', 'never'], { error: "must be 'changed', 'all' or 'never'" }),
			'changed',
		),
		syncKeysTo: plugin(isTarget, 'vercel({ ... })'),
		url: optionalUrl,
	} satisfies Record<keyof EnvironmentOptions, z.core.SomeType>,
	{ notObject: "must be an object, such as { deploy: 'npm run deploy' }" },
);

/** An environment as the schema checked it, before its keys' options are. */
type CheckedEnvironment = Omit<Environment, 'keys' | 'name'> & { readonly keys: KeyPlace | null };

/** The `environments` schema: keys are what the command line uses. */
export const environmentsSchema: z.ZodMiniType<Record<string, CheckedEnvironment>> = namedRecord(
	/^[\w-]+$/,
	{ example: "{ production: { deploy: 'npm run deploy' } }", keyRule: 'may only use letters, digits, "-" and "_"' },
	environment,
);

/**
 * Names each checked environment and checks that `dependsOn` names other
 * environments that depend on nothing themselves. A keys source shared by
 * several environments is checked once.
 */
export function readEnvironments(checked: Readonly<Record<string, CheckedEnvironment>>): Record<string, Environment> {
	const entries = Object.entries(checked);
	for (const [key, each] of entries) {
		checkEnvironment(key, each, checked);
	}
	const sources = unique(
		entries.flatMap(([key, each]) =>
			each.keys === null ? [] : { path: ['environments', key, 'keys'], source: placeSource(each.keys) },
		),
		({ source }) => source,
	);
	const checkedKeys = new Map(sources.map(({ path, source }) => [source, checkSource(source, path)] as const));
	return Object.fromEntries(
		entries.map(([key, each]) => [
			key,
			{
				...each,
				keys:
					each.keys === null
						? null
						: {
								keys: checkedKeys.get(placeSource(each.keys)) ?? [],
								place: each.keys.place,
								source: placeSource(each.keys),
							},
				name: each.url === null ? key : new URL(each.url).host,
				rollbackHint: each.rollbackHint ?? (each.rollback.length === 0 ? null : `owvy-ship rollback ${key}`),
			},
		]),
	);
}

/** The checks one environment needs beyond its schema: `dependsOn`, the keys its steps read, and `syncKeysTo`. */
function checkEnvironment(
	key: string,
	each: CheckedEnvironment,
	all: Readonly<Record<string, CheckedEnvironment>>,
): void {
	// Itself, an unknown name, or one that depends on others too (a chain is one level deep).
	const wrong = each.dependsOn.find((other) => (all[other]?.dependsOn.length ?? 1) > 0);
	if (wrong !== undefined) {
		throw configProblem(
			['environments', key, 'dependsOn'],
			`names "${wrong}", which must be another environment that depends on nothing`,
		);
	}

	checkSteps(key, each);
	if (each.syncKeysTo !== null && each.keys === null) {
		throw configProblem(
			['environments', key, 'syncKeysTo'],
			'needs keys: what it copies comes from there, such as keys: keys.Live',
		);
	}
}

/** The keys of `source`, checked; `path` is the first place it is used, for errors. */
function checkSource(source: KeySource, path: readonly PropertyKey[]): readonly CheckedKey[] {
	const problem = source.problem();
	if (problem !== null) {
		throw configProblem(path, `${source.name} ${problem}`);
	}

	return checkKeys(source, path);
}
