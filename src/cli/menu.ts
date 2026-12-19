// What `owvy-ship` asks when it runs in a terminal without a command: what
// to run, then which environment. It returns the command it picked, which
// runs as if typed, so the menu adds no behaviour of its own.

import type { Environment, ShipConfig } from '../config/config.js';
import type { Choice, Context } from './context.js';

import { CommandError } from '../lib/errors.js';
import { postsReleases } from '../release/reporter.js';

type Task = 'deploy' | 'help' | 'keys' | 'notify' | 'pending' | 'plan' | 'rollback';

const tasks: readonly Choice<Task>[] = [
	{ hint: 'check, deploy, tag and post', label: 'Deploy', value: 'deploy' },
	{ hint: 'deploy --dry-run', label: 'See what a deploy would do', value: 'plan' },
	{ hint: 'merged since the last deploy', label: "What's not deployed yet", value: 'pending' },
	{ hint: 'check, sync to the host, or write .env.local', label: 'Keys', value: 'keys' },
	{ hint: 'put the deploy before back', label: 'Roll back', value: 'rollback' },
	{ hint: "send the last deploy's release post again", label: 'Post the release again', value: 'notify' },
	{ label: 'Show every command', value: 'help' },
];

type KeysTask = 'check' | 'pull' | 'sync';

const keysTasks: readonly Choice<KeysTask>[] = [
	{ hint: 'env check', label: 'Check every required key has a value', value: 'check' },
	{ hint: 'env sync', label: 'Write every key to the host now', value: 'sync' },
	{ hint: 'env pull', label: 'Write .env.local for local work', value: 'pull' },
];

/** What a menu line says beside an environment: its host, when that isn't its key. */
const hintOf = (key: string, environment: Environment): Record<string, string> =>
	environment.name === key ? {} : { hint: environment.name };

/** Which environments a task can run on, how to ask for one, and what to say when none can. */
interface EnvironmentQuestion {
	readonly fits: (environment: Environment) => boolean;
	readonly none: string;
	readonly question: string;
}

/**
 * `command` for the environment to run on: the only one that fits, or the
 * one picked. Null when there is no terminal to ask in.
 */
async function withEnvironment(
	context: Context,
	config: ShipConfig,
	{ fits, none, question }: EnvironmentQuestion,
	command: (key: string) => string[],
): Promise<string[] | null> {
	const usable = Object.entries(config.environments).filter(([, environment]) => fits(environment));
	const [first, ...others] = usable;
	if (first === undefined) {
		throw new CommandError(none);
	}

	const key =
		others.length === 0
			? first[0]
			: await context.choose(
					question,
					usable.map(([each, environment]) => ({ label: each, value: each, ...hintOf(each, environment) })),
				);
	return key === null ? null : command(key);
}

/** Environments `deploy` takes: not disabled, with commands to run. */
const deployable = (question: string): EnvironmentQuestion => ({
	fits: ({ deploy, disabled }) => disabled === null && deploy.length > 0,
	none: 'No environment can be deployed: each is disabled or has no deploy commands in ship.config.ts.',
	question,
});

/** `env check|sync|pull <env>`, after asking which. */
async function keysCommand(context: Context, config: ShipConfig): Promise<string[] | null> {
	const action = await context.choose('What about the keys?', keysTasks);
	if (action === null) {
		return null;
	}

	const sync = action === 'sync';
	return withEnvironment(
		context,
		config,
		{
			fits: ({ keys, syncKeysTo }) => keys !== null && (!sync || syncKeysTo !== null),
			none: sync
				? 'No environment has both keys and syncKeysTo in ship.config.ts.'
				: 'No environment has keys in ship.config.ts.',
			question: "Which environment's keys?",
		},
		(key) => ['env', action, key],
	);
}

/** `notify <env>`, for environments with a reporter that posts releases. */
async function notifyCommand(context: Context, config: ShipConfig): Promise<string[] | null> {
	return withEnvironment(
		context,
		config,
		{
			fits: ({ reportTo }) => reportTo.some(postsReleases),
			none: 'No environment reports to one that posts releases, such as slack(), in ship.config.ts.',
			question: 'Post the last deploy of which environment?',
		},
		(key) => ['notify', key],
	);
}

/** How each task asks for what it needs and makes its command; null when there is no terminal. */
const commands: Readonly<
	Record<Exclude<Task, 'help'>, (context: Context, config: ShipConfig) => Promise<string[] | null>>
> = {
	deploy: async (context, config) =>
		withEnvironment(context, config, deployable('Deploy which environment?'), (key) => ['deploy', key]),
	keys: keysCommand,
	notify: notifyCommand,
	pending: async (context, config) =>
		withEnvironment(
			context,
			config,
			{
				fits: () => true,
				none: 'ship.config.ts has no environments.',
				question: 'Since the last deploy of which environment?',
			},
			(key) => ['pending', key],
		),
	plan: async (context, config) =>
		withEnvironment(context, config, deployable('Plan a deploy of which environment?'), (key) => [
			'deploy',
			key,
			'--dry-run',
		]),
	rollback: async (context, config) =>
		withEnvironment(
			context,
			config,
			{
				fits: ({ disabled, rollback }) => disabled === null && rollback.length > 0,
				none: 'No environment can be rolled back: none has rollback commands in ship.config.ts.',
				question: 'Roll back which environment?',
			},
			(key) => ['rollback', key],
		),
};

/**
 * The command a person picks from the menu, such as `['deploy', 'preview']`.
 * Null for the help text: when they ask for it, or there is no terminal.
 */
export async function pickCommand(context: Context): Promise<string[] | null> {
	const task = await context.choose('What do you want to run?', tasks);
	return task === null || task === 'help' ? null : commands[task](context, await context.loadConfig());
}
