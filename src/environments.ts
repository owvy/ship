import type { EnvSource, EnvTarget } from './env/plugin.js';

import {
	ConfigError,
	configFileName,
	isObject,
	type Json,
	onlyKnownKeys,
	optionalText,
	section,
	text,
} from './config-values.js';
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
	/** How messages name it: the host of `url`, such as `karamelo.app`, else its key. */
	readonly name: string;
	/** Whether its deploys are posted to the channels in `ship.notify`. */
	readonly notify: boolean;
	/** How to undo a deploy, shown (never run) when `afterDeploy` fails, such as `vercel rollback`. */
	readonly rollbackHint: string | null;
	/** Where `owvy-ship env sync` copies its variables, such as `vercel({ ... })`, or null. */
	readonly envTo: EnvTarget | null;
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
	readonly notify?: boolean;
	readonly rollbackHint?: string;
	/** Where `owvy-ship env sync` copies its variables, such as `vercel({ environment })`. */
	readonly envTo?: EnvTarget;
	/** Where it runs, such as `https://karamelo.app`. Messages name it by its host. */
	readonly url?: string;
}

function readStep(value: unknown, where: string): Step {
	if (typeof value === 'string' && value.trim() !== '') {
		return { env: {}, run: value };
	}

	if (!isObject(value)) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a command or { run, env }.`);
	}

	onlyKnownKeys(value, ['run', 'env'], where);
	const env: Record<string, string> = {};
	const variables = Object.entries(section(value, 'env'));
	for (const [name, variable] of variables) {
		if (!/^[a-z_]\w*$/i.test(name)) {
			throw new ConfigError(`${configFileName}: "ship.${where}.env" has an invalid variable name "${name}".`);
		}

		env[name] = text({ variable }, 'variable', `${where}.env.${name}`, '');
	}

	return { env, run: text(value, 'run', `${where}.run`, '') };
}

function readSteps(source: Json, key: string, where: string): Step[] {
	const value = source[key] ?? [];
	const list: readonly unknown[] = Array.isArray(value) ? value : [value];
	return list.map((step, index) => readStep(step, `${where}.${key}[${index}]`));
}

function flag(source: Json, key: string, where: string): boolean {
	const value = source[key] ?? false;
	if (typeof value !== 'boolean') {
		throw new ConfigError(`${configFileName}: "ship.${where}.${key}" must be true or false.`);
	}

	return value;
}

function readDependsOn(source: Json, where: string): string[] {
	const value: unknown = source['dependsOn'] ?? [];
	const keys: readonly unknown[] = Array.isArray(value) ? value : [null];
	const named = keys.filter((key) => typeof key === 'string');
	if (named.length !== keys.length) {
		throw new ConfigError(`${configFileName}: "ship.${where}.dependsOn" must be a list of environment keys.`);
	}

	return named;
}

function plugin<T>(source: Json, key: string, where: string, guard: (value: unknown) => value is T): T | null {
	const value = source[key] ?? null;
	if (value === null) {
		return null;
	}

	if (!guard(value)) {
		const example = key === 'envFrom' ? 'onePassword({ ... })' : 'vercel({ ... })';
		throw new ConfigError(`${configFileName}: "ship.${where}.${key}" must be a plugin, such as ${example}.`);
	}

	return value;
}

// Every option, so a new one can't be left out of the unknown-key check.
const environmentKeys = Object.keys({
	afterDeploy: true,
	beforeDeploy: true,
	confirmByTyping: true,
	dependsOn: true,
	deploy: true,
	disabled: true,
	envFrom: true,
	notify: true,
	rollbackHint: true,
	envTo: true,
	url: true,
} satisfies Record<keyof EnvironmentOptions, true>);

function readDisabled(source: Json, where: string): string | null {
	const value = source['disabled'] ?? false;
	if (value === false) {
		return null;
	}

	if (value === true) {
		return 'no reason given';
	}

	if (typeof value !== 'string' || value.trim() === '') {
		throw new ConfigError(`${configFileName}: "ship.${where}.disabled" must be true, false or the reason.`);
	}

	return value;
}

function readUrl(source: Json, where: string): string | null {
	const value = optionalText(source, 'url', `${where}.url`);
	if (value !== null && !/^https?:\/\/[^\s/]+/.test(value)) {
		throw new ConfigError(
			`${configFileName}: "ship.${where}.url" must be an http(s) address, such as https://example.com.`,
		);
	}

	return value;
}

function readEnvironment(key: string, source: Json): Environment {
	const where = `environments.${key}`;
	if ('env' in source) {
		throw new ConfigError(
			`${configFileName}: "ship.${where}.env" is not an option. Where its variables come from is envFrom, such as envFrom: onePassword({ ... }); variables for one command go on that step: { run, env }.`,
		);
	}

	onlyKnownKeys(source, environmentKeys, where);
	const url = readUrl(source, where);
	return {
		afterDeploy: readSteps(source, 'afterDeploy', where),
		beforeDeploy: readSteps(source, 'beforeDeploy', where),
		confirmByTyping: flag(source, 'confirmByTyping', where),
		dependsOn: readDependsOn(source, where),
		deploy: source['deploy'] === null ? [] : readSteps(source, 'deploy', where),
		disabled: readDisabled(source, where),
		envFrom: plugin(source, 'envFrom', where, isSource),
		name: url === null ? key : new URL(url).host,
		notify: flag(source, 'notify', where),
		rollbackHint: optionalText(source, 'rollbackHint', `${where}.rollbackHint`),
		envTo: plugin(source, 'envTo', where, isTarget),
		url,
	};
}

/**
 * Reads `ship.environments`, checking that `dependsOn` names other
 * environments that depend on nothing themselves.
 */
export function readEnvironments(source: Json): Record<string, Environment> {
	const environments: Record<string, Environment> = {};
	const entries = Object.entries(section(source, 'environments'));
	for (const [key, value] of entries) {
		if (!/^[\w-]+$/.test(key)) {
			throw new ConfigError(`${configFileName}: ship.environments "${key}" may only use letters, digits, "-" and "_".`);
		}

		if (!isObject(value)) {
			throw new ConfigError(
				`${configFileName}: "ship.environments.${key}" must be an object, such as { deploy: 'npm run deploy' }.`,
			);
		}

		environments[key] = readEnvironment(key, value);
	}

	for (const [key, environment] of Object.entries(environments)) {
		const wrong = environment.dependsOn.find(
			(other) => other === key || (environments[other]?.dependsOn.length ?? 1) > 0,
		);
		if (wrong !== undefined) {
			throw new ConfigError(
				`${configFileName}: "ship.environments.${key}.dependsOn" names "${wrong}", which must be another environment that depends on nothing.`,
			);
		}
	}

	return environments;
}
