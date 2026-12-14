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
import { type Environment, type EnvironmentOptions, environmentsSchema, readEnvironments } from './environments.js';

export { configFileName } from './config-values.js';
export type { Environment, EnvironmentKeys, EnvironmentOptions, Step, StepOption, StepValue } from './environments.js';

/** Where `owvy-ship screenshot` opens pages. */
export interface ScreenshotSettings {
	/** Where the app runs locally; a page path is opened from here. */
	readonly baseUrl: string;
	/** A Chromium to use instead of Playwright's own, or null. */
	readonly browserPath: string | null;
	/** A CSS selector for loading placeholders: the shot waits until none is on the page. */
	readonly waitUntilHidden: string | null;
}

/** The settings of `ship.config.ts`, with defaults filled in. */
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

/** What you may set in `ship.config.ts`; everything is optional. */
export interface ShipOptions {
	readonly changelog?: Partial<ShipConfig['changelog']>;
	readonly environments?: Readonly<Record<string, EnvironmentOptions>>;
	readonly defaultBranch?: string;
	readonly media?: Partial<ShipConfig['media']>;
	readonly notify?: { readonly slack?: Partial<SlackSettings> };
	readonly releaseNote?: Partial<ShipConfig['releaseNote']>;
	readonly screenshots?: Partial<ScreenshotSettings>;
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

/** The file earlier versions read, with everything under `ship`. */
const oldConfigFileNames = ['owvy.config.ts', 'owvy.config.mts', 'owvy.config.js', 'owvy.config.mjs'];

const slackSchema = options({
	channel: textOr('#release'),
	token: z._default(secretReference(), 'env:SLACK_BOT_TOKEN'),
});

const optionalSlack = z._default(z.nullable(slackSchema), null);

// Every option of ShipOptions has a schema (the `satisfies`), and an
// option the schema doesn't know is an error with a "Did you mean".
const shipSchema = options(
	{
		changelog: group({ directory: textOr('changelog'), maxBullets: count(5) }),
		defaultBranch: textOr('main'),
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
	} satisfies Record<keyof ShipOptions, z.core.SomeType>,
	{
		moved: {
			ship: `${configFileName} has no ship section: move what is under ship to the top`,
			envVariables:
				'Keys are listed where they are kept, such as const keys = onePasswordKeys({ vault, items, keys: { DATABASE_URL: {} } }), and each environment picks one place: keys: keys.Live',
		},
	},
);

/**
 * Checks the `ship` section of `ship.config.ts` and fills in its defaults.
 * `repository` is `owner/name` on GitHub (`loadConfig` reads it from git),
 * or null when it is unknown.
 */
export function parseConfig(source: unknown, repository: string | null = null): ShipConfig {
	const ship = parseWith(shipSchema, source);
	const environments = readEnvironments(ship.environments);
	const silent = Object.entries(environments).find(([, environment]) => environment.notify);
	if (silent !== undefined && ship.notify.slack === null) {
		throw configProblem(['environments', silent[0], 'notify'], 'needs "notify.slack"');
	}

	return {
		...ship,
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
 * Reads `ship.config.ts` (or .mts, .js, .mjs) in `rootDirectory`; no file
 * means every default. Node loads `.ts` itself (22.18 or later).
 * `originUrl` reads the `origin` remote, for the GitHub repository;
 * `GITHUB_REPOSITORY` (set in GitHub Actions) is the fallback.
 */
export async function loadConfig(rootDirectory: string, originUrl: () => Promise<string>): Promise<ShipConfig> {
	const find = (names: readonly string[]): string | undefined =>
		names.map((name) => path.join(rootDirectory, name)).find((name) => existsSync(name));
	const file = find(configFileNames);
	const old = find(oldConfigFileNames);
	if (file === undefined && old !== undefined) {
		throw new ConfigError(
			`${path.basename(old)} is now ${configFileName}, with no ship section: rename it, and move what is under ship to the top.`,
		);
	}

	let settings: unknown = {};
	if (file !== undefined) {
		let loaded: unknown;
		try {
			loaded = await import(pathToFileURL(file).href);
		} catch (error) {
			throw new ConfigError(`Could not load ${path.basename(file)}: ${errorText(error)}`);
		}

		settings = isObject(loaded) ? loaded['default'] : undefined;
		if (!isObject(settings)) {
			throw new ConfigError(`${path.basename(file)} must \`export default defineConfig({ ... })\`.`);
		}
	}

	const repository = repositoryFromRemote(await readOrEmpty(originUrl)) ?? process.env['GITHUB_REPOSITORY'] ?? null;
	return parseConfig(settings, repository === '' ? null : repository);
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
			? `No environments in ${configFileName}. Add one under environments, such as production: { url: 'https://example.com', deploy: 'npm run deploy' }.`
			: `Unknown environment "${key}". Use ${known.join(' or ')}.`,
	);
}

/** An error's message, or the value as text. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
