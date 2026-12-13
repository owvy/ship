import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as z from 'zod/mini';

import {
	ConfigError,
	configFileName,
	configProblem,
	count,
	group,
	isObject,
	optionalText,
	options,
	parseWith,
	secretReference,
	textList,
	textOr,
} from './config-values.js';
import { type DeclaredVariable, envVariablesSchema, readEnvVariables, type VariableOptions } from './env/settings.js';
import { type Environment, type EnvironmentOptions, environmentsSchema, readEnvironments } from './environments.js';

export { configFileName } from './config-values.js';
export type { Environment, EnvironmentOptions, Step, StepOption } from './environments.js';

/** Where `owvy-ship screenshot` opens pages. */
export interface ScreenshotSettings {
	/** Where the app runs locally; a page path is opened from here. */
	readonly baseUrl: string;
	/** A Chromium to use instead of Playwright's own, or null. */
	readonly browserPath: string | null;
	/** A CSS selector for loading placeholders: the shot waits until none is on the page. */
	readonly waitUntilHidden: string | null;
}

/** The `ship` settings of `owvy.config.ts`, with defaults filled in. */
export interface ShipConfig {
	readonly changelog: {
		/** Folder holding `HISTORY.md`, `pending/` and `media/`. */
		readonly directory: string;
		/** Most bullets a fragment may have at review time. */
		readonly maxBullets: number;
	};
	/** The branch deploys ship from: GitHub's default branch. */
	readonly defaultBranch: string;
	readonly media: {
		readonly maxClipBytes: number;
		readonly maxFiles: number;
		readonly maxImageBytes: number;
	};
	/** Where the release post goes; null posts nowhere. */
	readonly notify: { readonly slack: SlackSettings | null };
	readonly releaseNote: {
		readonly maxBulletLength: number;
		readonly maxBullets: number;
		readonly maxHeadlineLength: number;
	};
	/** Variables that need more than a value, for `owvy-ship env`. */
	readonly envVariables: readonly DeclaredVariable[];
	readonly environments: Readonly<Record<string, Environment>>;
	/** `owner/name` on GitHub, read from the `origin` remote. */
	readonly repository: string;
	readonly screenshots: ScreenshotSettings;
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
	 * variable) or `cmd:<command>` (whatever the command prints).
	 */
	readonly token: string;
}

/** What you may set under `ship` in `owvy.config.ts`; everything is optional. */
export interface ShipOptions {
	readonly changelog?: Partial<ShipConfig['changelog']>;
	/** Variables that need more than a value: required ones, public ones, notes. */
	readonly envVariables?: Readonly<Record<string, VariableOptions>>;
	readonly environments?: Readonly<Record<string, EnvironmentOptions>>;
	readonly defaultBranch?: string;
	readonly media?: Partial<ShipConfig['media']>;
	readonly notify?: { readonly slack?: Partial<SlackSettings> };
	readonly releaseNote?: Partial<ShipConfig['releaseNote']>;
	readonly screenshots?: Partial<ScreenshotSettings>;
	/** Paths to warn about when they changed since the last deploy: `['prisma/migrations/**']`. */
	readonly warnWhenChanged?: readonly string[];
}

/** `owvy.config.ts`: settings for owvy tools, one section each. */
export interface OwvyConfig {
	readonly ship?: ShipOptions;
}

/**
 * Types `owvy.config.ts`, so the editor checks and completes it:
 * `export default defineConfig({ ship: { sites: { … } } })`.
 */
export function defineConfig(config: OwvyConfig): OwvyConfig {
	return config;
}

/** Every name `loadConfig` looks for, in order. */
const configFileNames = [configFileName, 'owvy.config.mts', 'owvy.config.js', 'owvy.config.mjs'];

const slackSchema = options({
	channel: textOr('#release'),
	token: z._default(secretReference(), 'env:SLACK_BOT_TOKEN'),
});

const optionalSlack = z._default(z.nullable(slackSchema), null);

// Every option of ShipOptions has a schema (the `satisfies`), and an
// option the schema doesn't know is an error with a "Did you mean".
const shipSchema = options({
	changelog: group({ directory: textOr('changelog'), maxBullets: count(5) }),
	defaultBranch: textOr('main'),
	envVariables: envVariablesSchema,
	environments: environmentsSchema,
	media: group({ maxClipBytes: count(5_000_000), maxFiles: count(3), maxImageBytes: count(1_000_000) }),
	notify: group({ slack: optionalSlack }),
	releaseNote: group({ maxBulletLength: count(100), maxBullets: count(3), maxHeadlineLength: count(60) }),
	screenshots: group({
		baseUrl: textOr('http://localhost:3000'),
		browserPath: optionalText(),
		waitUntilHidden: optionalText(),
	}),
	warnWhenChanged: textList("paths, such as ['prisma/migrations/**']"),
} satisfies Record<keyof ShipOptions, z.core.SomeType>);

/**
 * Checks the `ship` section of `owvy.config.ts` and fills in its defaults.
 * `repository` is `owner/name` on GitHub (`loadConfig` reads it from git),
 * or null when it is unknown.
 */
export function parseConfig(source: unknown, repository: string | null = null): ShipConfig {
	const ship = parseWith(shipSchema, source);
	const environments = readEnvironments(ship.environments);
	const silent = Object.entries(environments).find(([, environment]) => environment.notify);
	if (silent !== undefined && ship.notify.slack === null) {
		throw configProblem(['environments', silent[0], 'notify'], 'needs "ship.notify.slack"');
	}

	return {
		...ship,
		envVariables: readEnvVariables(ship.envVariables, Object.keys(environments)),
		environments,
		repository: repository ?? 'unknown/repository',
	};
}

/** `owner/name` from a GitHub remote URL (https or ssh), or null. */
export function repositoryFromRemote(url: string): string | null {
	const match = /github\.com[/:](?<owner>[\w.-]+)\/(?<name>[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
	return match?.groups === undefined ? null : `${match.groups['owner'] ?? ''}/${match.groups['name'] ?? ''}`;
}

/**
 * Reads the `ship` section of `owvy.config.ts` (or .mts, .js, .mjs) in
 * `rootDirectory`; no file means every default. Node loads `.ts` itself
 * (22.18 or later). `originUrl` reads the `origin` remote, for the GitHub
 * repository; `GITHUB_REPOSITORY` (set in GitHub Actions) is the fallback.
 */
export async function loadConfig(rootDirectory: string, originUrl: () => Promise<string>): Promise<ShipConfig> {
	const file = configFileNames.map((name) => path.join(rootDirectory, name)).find((name) => existsSync(name));
	let ship: unknown = {};
	if (file !== undefined) {
		let loaded: unknown;
		try {
			loaded = await import(pathToFileURL(file).href);
		} catch (error) {
			throw new ConfigError(`Could not load ${path.basename(file)}: ${errorText(error)}`);
		}

		const config = isObject(loaded) ? loaded['default'] : undefined;
		if (!isObject(config)) {
			throw new ConfigError(`${path.basename(file)} must \`export default defineConfig({ ... })\`.`);
		}

		ship = config['ship'] ?? {};
	}

	const repository = repositoryFromRemote(await readOrEmpty(originUrl)) ?? process.env['GITHUB_REPOSITORY'] ?? null;
	return parseConfig(ship, repository === '' ? null : repository);
}

/** What `read` resolves to, or '' when it fails. */
async function readOrEmpty(read: () => Promise<string>): Promise<string> {
	try {
		return await read();
	} catch {
		return '';
	}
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
			? `No environments in ${configFileName}. Add one under ship.environments, such as production: { url: 'https://example.com', deploy: 'npm run deploy' }.`
			: `Unknown environment "${key}". Use ${known.join(' or ')}.`,
	);
}

/** An error's message, or the value as text. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
