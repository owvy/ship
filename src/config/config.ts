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
	group,
	options,
	parseWith,
	secretReference,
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
	readonly token: KeyReference | string;
}

/** What you may set in `ship.config.ts`; everything is optional. */
export interface ShipOptions {
	readonly changelog?: Partial<ShipConfig['changelog']>;
	readonly defaultBranch?: string;
	readonly environments?: Readonly<Record<string, EnvironmentOptions>>;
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
const slackToken = z.union([secretReference(), sharedKey], {
	error: 'must start with op://, env:, cmd:, or be a shared key, such as slack.SLACK_BOT_TOKEN',
});

const slackSchema = options({
	channel: textOr('#release'),
	token: z._default(slackToken, 'env:SLACK_BOT_TOKEN'),
});

const optionalSlack = z._default(z.nullable(slackSchema), null);

// Every option of ShipOptions has a schema (the `satisfies`), and an
// option the schema doesn't know is an error with a "Did you mean".
const shipSchema = options({
	changelog: group({ directory: textOr('changelog') }),
	defaultBranch: textOr('main'),
	environments: environmentsSchema,
	notify: group({ slack: optionalSlack }),
	warnWhenChanged: textList("paths, such as ['prisma/migrations/**']"),
} satisfies Record<keyof ShipOptions, z.core.SomeType>);

/**
 * Checks what `ship.config.ts` exports and fills in its defaults.
 * `repository` is `owner/name` on GitHub (`loadConfig` reads it from git),
 * or null when it is unknown.
 */
export function parseConfig(source: unknown, repository: string | null = null): ShipConfig {
	const ship = parseWith(shipSchema, source);
	const environments = readEnvironments(ship.environments);
	const posting = Object.entries(environments).find(([, environment]) => environment.notify);
	if (posting !== undefined && ship.notify.slack === null) {
		throw configProblem(['environments', posting[0], 'notify'], 'needs "notify.slack"');
	}

	checkTokenKey(ship.notify.slack?.token);

	return {
		...ship,
		environments,
		repository: repository ?? 'unknown/repository',
	};
}

/** A Slack token given as a key must be a shared key: one bot posts for every environment. */
function checkTokenKey(token: KeyReference | string | undefined): void {
	if (!isKeyReference(token)) {
		return;
	}

	const where = ['notify', 'slack', 'token'];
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
