import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as z from 'zod/mini';

import { isKeyReference, type KeyReference, referenceSource, sharedPlaceOf } from '../keys/keys.js';
import { CommandError } from '../lib/errors.js';
import { isRecord } from '../lib/json.js';
import { errorText } from '../lib/text.js';
import {
	checkSource,
	type Environment,
	type EnvironmentOptions,
	environmentsSchema,
	readEnvironments,
} from './environments.js';
import {
	ConfigError,
	configFileName,
	configProblem,
	flag,
	group,
	options,
	parseWith,
	secretReference,
	text,
	textList,
	textOr,
} from './schema.js';

export type {
	Environment,
	EnvironmentKeys,
	EnvironmentOptions,
	Step,
	StepCode,
	StepContext,
	StepOption,
	StepValue,
} from './environments.js';
export { configFileName } from './schema.js';

/** The settings of `ship.config.ts`, with defaults filled in. */
export interface ShipConfig {
	readonly changelog: {
		/** Folder holding `HISTORY.md`, `pending/` and `media/`. */
		readonly directory: string;
	};
	/** The branch deploys ship from: GitHub's default branch. */
	readonly defaultBranch: string;
	readonly environments: Readonly<Record<string, Environment>>;
	/** What GitHub shows of deploys, or null for nothing. */
	readonly github: GitHubSettings | null;
	/** Where the release post goes; null posts nowhere. */
	readonly notify: { readonly slack: SlackSettings | null };
	/** `owner/name` on GitHub, read from the `origin` remote. */
	readonly repository: string;
	/**
	 * Paths to warn about, as git pathspecs, such as
	 * `['prisma/migrations/**', 'vercel.json']`. `pending` and `deploy` list
	 * the files under them that changed since the last deploy; they never block.
	 */
	readonly warnWhenChanged: readonly string[];
}

/** A Slack bot that posts releases. */
export interface SlackSettings {
	/** Channel the bot posts to; the bot must be a member. */
	readonly channel: string;
	/**
	 * Where the bot token is (`chat:write` and `files:write`):
	 * `op://vault/item/field` (1Password CLI), `env:NAME` (an environment
	 * variable), `cmd:<command>` (whatever the command prints), or a shared
	 * key of a keys plugin, such as `slack.SLACK_BOT_TOKEN` from
	 * `onePasswordKeys({ vault, items: [], keys: {}, shared: { item, keys: { SLACK_BOT_TOKEN: {} } } })`.
	 */
	readonly token: TokenSource;
}

/** Where a token is read from, as for Slack's: a secret reference, or a shared key. */
type TokenSource = KeyReference | string;

/** What ship shows on GitHub of each deploy: its status, not the release post. */
export interface GitHubSettings {
	/** A comment on each pull request a deploy brings live, or null for none. */
	readonly comments: {
		/** The most pull requests one deploy comments on; with more, a long-overdue deploy, it comments on none. */
		readonly limit: number;
	} | null;
	/** Whether each deploy shows as a deployment on GitHub: in progress, then live or failed, linking the site. */
	readonly deployments: boolean;
	/** The environments it reports, by key, such as `['production']`; null for every one. */
	readonly environments: readonly string[] | null;
	/**
	 * Where the token is, in the forms Slack's takes; null reads
	 * `GITHUB_TOKEN`, then the `gh` sign-in. It needs `deployments: write`
	 * and, for comments, `pull-requests: write`.
	 */
	readonly token: TokenSource | null;
}

/** `github` as written in `ship.config.ts`. */
interface GitHubOptions {
	/** `true`, or `{ limit }` (default 50), to comment "Live on acme.app" on each pull request a deploy brings live. Default off. */
	readonly comments?: boolean | { readonly limit?: number };
	/** Show each deploy as a deployment on GitHub. Default on. */
	readonly deployments?: boolean;
	/** Only these environments, by key, such as `['production']`. Default: every one. */
	readonly environments?: readonly string[];
	/** Where the token is; default `GITHUB_TOKEN`, then the `gh` sign-in. */
	readonly token?: TokenSource;
}

/** What you may set in `ship.config.ts`; everything is optional. */
export interface ShipOptions {
	readonly changelog?: Partial<ShipConfig['changelog']>;
	readonly defaultBranch?: string;
	readonly environments?: Readonly<Record<string, EnvironmentOptions>>;
	/** Deploy status on GitHub: deployments, and comments on pull requests that went live. */
	readonly github?: GitHubOptions;
	readonly notify?: { readonly slack?: Partial<SlackSettings> };
	/** Paths to warn about when they changed since the last deploy: `['prisma/migrations/**']`. */
	readonly warnWhenChanged?: readonly string[];
}

/**
 * Types `ship.config.ts`, so the editor checks and completes it:
 * `export default defineConfig({ environments: { … } })`.
 */
export function defineConfig(config: ShipOptions): ShipOptions {
	return config;
}

/** Every name `loadConfig` looks for, in order. */
const configFileNames = [configFileName, 'ship.config.mts', 'ship.config.js', 'ship.config.mjs'];

const sharedKey = z.custom<KeyReference>(isKeyReference);
const tokenSource = (example: string): z.ZodMiniType<TokenSource> =>
	z.union([secretReference(), sharedKey], {
		error: `must start with op://, env:, cmd:, or be a shared key, such as ${example}`,
	});

const slackSchema = options({
	channel: textOr('#release'),
	token: z._default(tokenSource('slack.SLACK_BOT_TOKEN'), 'env:SLACK_BOT_TOKEN'),
});

const optional = <Output>(schema: z.ZodMiniType<Output>): z.ZodMiniType<Output | null> =>
	z._default(z.nullable(schema), null);

/** `comments: true` is every default, `false` none. */
function commentsObject(value: unknown): unknown {
	if (typeof value !== 'boolean') {
		return value;
	}

	return value ? {} : null;
}

const atLeastOne = 'must be a whole number of at least 1';
const limit = z.int({ error: atLeastOne }).check(z.gte(1, atLeastOne));
const commentsSchema = options({ limit: z._default(limit, 50) }, { notObject: 'must be true, false or { limit }' });

const commentsOption = z.pipe(z.transform(commentsObject), z.nullable(commentsSchema));

const environmentKeys = z.array(text(), { error: "must be a list of environment keys, such as ['production']" });

const githubSchema = options({
	comments: optional(commentsOption),
	deployments: flag(true),
	environments: optional(environmentKeys),
	token: optional(tokenSource('github.GITHUB_TOKEN')),
});

// Every option of ShipOptions has a schema (the `satisfies`), and an
// option the schema doesn't know is an error with a "Did you mean".
const shipSchema = options({
	changelog: group({ directory: textOr('changelog') }),
	defaultBranch: textOr('main'),
	environments: environmentsSchema,
	github: optional(githubSchema),
	notify: group({ slack: optional(slackSchema) }),
	warnWhenChanged: textList("paths, such as ['prisma/migrations/**']"),
} satisfies Record<keyof ShipOptions, z.core.SomeType>);

/**
 * Checks what `ship.config.ts` exports and fills in its defaults.
 * `repository` is `owner/name` on GitHub (`loadConfig` reads it from git),
 * or null when it is unknown.
 */
export function parseConfig(source: unknown, repository: string | null = null): ShipConfig {
	const ship = parseWith(shipSchema, source);
	const { github } = ship;
	checkGitHub(github, Object.keys(ship.environments));
	const environments = readEnvironments(ship.environments, (key) => {
		const reported = github !== null && (github.environments?.includes(key) ?? true);
		return { comments: reported && github.comments !== null, deployments: reported && github.deployments };
	});
	const posting = Object.entries(environments).find(([, environment]) => environment.notify);
	if (posting !== undefined && ship.notify.slack === null) {
		throw configProblem(['environments', posting[0], 'notify'], 'needs "notify.slack"');
	}

	checkTokenKey(ship.notify.slack?.token, ['notify', 'slack', 'token']);
	checkTokenKey(github?.token ?? undefined, ['github', 'token']);

	return {
		...ship,
		environments,
		repository: repository ?? 'unknown/repository',
	};
}

/** `github` must turn something on, for environments that exist. */
function checkGitHub(github: GitHubSettings | null, keys: readonly string[]): void {
	if (github === null) {
		return;
	}

	if (!github.deployments && github.comments === null) {
		throw configProblem(['github'], 'turns nothing on: set deployments or comments');
	}

	const unknown = github.environments?.find((key) => !keys.includes(key));
	if (unknown !== undefined) {
		throw configProblem(['github', 'environments'], `names "${unknown}", which is not an environment`);
	}
}

/** A token given as a key must be a shared key: one token serves every environment. */
function checkTokenKey(token: TokenSource | undefined, where: readonly string[]): void {
	if (!isKeyReference(token)) {
		return;
	}

	checkSource(referenceSource(token), where);
	if (sharedPlaceOf(token) === null) {
		throw configProblem(
			where,
			`reads keys.${token.key}, which is not a shared key. One token posts for every environment: list it in shared.keys`,
		);
	}
}

/** `owner/name` from a GitHub remote URL (https or ssh), or null. */
export function repositoryFromRemote(url: string): string | null {
	const match = /github\.com[/:](?<repository>[\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
	return match?.groups?.['repository'] ?? null;
}

/** The module `file` exports; a ConfigError when it doesn't load. */
async function importFile(file: string): Promise<unknown> {
	try {
		return (await import(pathToFileURL(file).href)) as unknown;
	} catch (error) {
		throw new ConfigError(`Could not load ${path.basename(file)}: ${errorText(error)}`);
	}
}

/** What `read` resolves to, or '' when it fails (no origin remote). */
async function readOrEmpty(read: () => Promise<string>): Promise<string> {
	try {
		return await read();
	} catch {
		return '';
	}
}

/** What `file` exports as default, checked to be an object. */
async function importConfig(file: string): Promise<unknown> {
	const name = path.basename(file);
	const loaded = await importFile(file);
	const settings = isRecord(loaded) ? loaded['default'] : undefined;
	if (!isRecord(settings)) {
		throw new ConfigError(`${name} must \`export default defineConfig({ ... })\`.`);
	}

	return settings;
}

/**
 * Reads `ship.config.ts` (or .mts, .js, .mjs) in `rootDirectory`; no file
 * means every default. Node loads `.ts` itself (22.18 or later).
 * `originUrl` reads the `origin` remote, for the GitHub repository;
 * `GITHUB_REPOSITORY` (set in GitHub Actions) is the fallback.
 */
export async function loadConfig(
	rootDirectory: string,
	from: { readonly env: Readonly<Record<string, string | undefined>>; readonly originUrl: () => Promise<string> },
): Promise<ShipConfig> {
	const file = configFileNames.map((name) => path.join(rootDirectory, name)).find((name) => existsSync(name));
	const settings = file === undefined ? {} : await importConfig(file);
	const repository = repositoryFromRemote(await readOrEmpty(from.originUrl)) ?? from.env['GITHUB_REPOSITORY'] ?? null;
	return parseConfig(settings, repository === '' ? null : repository);
}

/** The environment called `key`, or an error naming the ones there are. */
export function findEnvironment(config: ShipConfig, key: string): Environment {
	const environment = config.environments[key];
	if (environment !== undefined) {
		return environment;
	}

	const known = Object.keys(config.environments);
	throw new ConfigError(
		known.length === 0
			? `No environments in ${configFileName}. Add one under environments, such as production: { url: 'https://example.com', deploy: 'npm run deploy' }.`
			: `Unknown environment "${key}". Use ${known.join(' or ')}.`,
	);
}

/** The environment named first in `positional`, or the only one configured. */
export function pickEnvironment(
	config: ShipConfig,
	positional: readonly string[],
): { readonly key: string; readonly site: Environment } {
	const keys = Object.keys(config.environments);
	if (positional.length === 0 && keys.length > 1) {
		throw new CommandError(`Name the environment: ${keys.join(' or ')}.`);
	}

	const [key = keys[0] ?? ''] = positional;
	return { key, site: findEnvironment(config, key) };
}

/** `https://github.com/owner/name`. */
export const repositoryUrl = (config: ShipConfig): string => `https://github.com/${config.repository}`;
