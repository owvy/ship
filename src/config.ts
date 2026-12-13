import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
	ConfigError,
	configFileName,
	count,
	isObject,
	type Json,
	onlyKnownKeys,
	optionalText,
	secretPrefixes,
	section,
	text,
} from './config-values.js';
import { type DeclaredVariable, readEnvVariables, type VariableOptions } from './env/settings.js';
import { type Environment, type EnvironmentOptions, readEnvironments } from './environments.js';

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
	/** Where the agent skills are installed, relative to the repository. */
	readonly skills: { readonly folders: readonly string[] };
	/**
	 * Files that make a deploy risky, by label: a git pathspec each, such as
	 * `{ migrations: 'prisma/migrations/**' }`. `pending` and `deploy` list
	 * the ones changed since the last deploy before anything ships.
	 */
	readonly riskyFiles: Readonly<Record<string, string>>;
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
	/** Files that make a deploy risky, by label: `{ migrations: 'prisma/migrations/**' }`. */
	readonly riskyFiles?: Readonly<Record<string, string>>;
	readonly skills?: { readonly folders?: readonly string[] };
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

const defaults = {
	changelog: { directory: 'changelog', maxBullets: 5 },
	defaultBranch: 'main',
	media: { maxClipBytes: 5_000_000, maxFiles: 3, maxImageBytes: 1_000_000 },
	releaseNote: { maxBulletLength: 100, maxBullets: 3, maxHeadlineLength: 60 },
	slack: { channel: '#release', token: 'env:SLACK_BOT_TOKEN' },
} as const;

// Every option, so a new one can't be left out of the unknown-key check.
const shipKeys = Object.keys({
	changelog: true,
	envVariables: true,
	environments: true,
	defaultBranch: true,
	media: true,
	notify: true,
	releaseNote: true,
	screenshots: true,
	skills: true,
	riskyFiles: true,
} satisfies Record<keyof ShipOptions, true>);

/** Where agent skills go unless `ship.skills.folders` says otherwise. */
export const defaultSkillFolders: readonly string[] = ['.claude/skills', '.agents/skills'];

function readScreenshots(source: Json): ScreenshotSettings {
	const screenshots = section(source, 'screenshots');
	onlyKnownKeys(screenshots, ['baseUrl', 'browserPath', 'waitUntilHidden'], 'screenshots');
	return {
		baseUrl: text(screenshots, 'baseUrl', 'screenshots.baseUrl', 'http://localhost:3000'),
		browserPath: optionalText(screenshots, 'browserPath', 'screenshots.browserPath'),
		waitUntilHidden: optionalText(screenshots, 'waitUntilHidden', 'screenshots.waitUntilHidden'),
	};
}

function readSlack(source: Json): SlackSettings | null {
	const notify = section(source, 'notify');
	onlyKnownKeys(notify, ['slack'], 'notify');
	if (notify['slack'] === undefined || notify['slack'] === null) {
		return null;
	}

	const slack = section(notify, 'slack');
	onlyKnownKeys(slack, ['channel', 'token'], 'notify.slack');
	const token = text(slack, 'token', 'notify.slack.token', defaults.slack.token);
	if (secretPrefixes.every((prefix) => !token.startsWith(prefix))) {
		throw new ConfigError(`${configFileName}: "ship.notify.slack.token" must start with ${secretPrefixes.join(', ')}.`);
	}

	return { channel: text(slack, 'channel', 'notify.slack.channel', defaults.slack.channel), token };
}

function readRiskyFiles(source: Json): Record<string, string> {
	const riskyFiles: Record<string, string> = {};
	const entries = Object.entries(section(source, 'riskyFiles'));
	for (const [label, value] of entries) {
		riskyFiles[label] = text({ value }, 'value', `riskyFiles.${label}`, '');
	}

	return riskyFiles;
}

function readFolders(source: Json): string[] {
	const skills = section(source, 'skills');
	onlyKnownKeys(skills, ['folders'], 'skills');
	const value = skills['folders'] ?? defaultSkillFolders;
	if (!Array.isArray(value) || value.some((folder) => typeof folder !== 'string' || folder === '')) {
		throw new ConfigError(`${configFileName}: "ship.skills.folders" must be a list of folders.`);
	}

	return value.filter((folder) => typeof folder === 'string');
}

/**
 * Checks the `ship` section of `owvy.config.ts` and fills in its defaults.
 * `repository` is `owner/name` on GitHub (`loadConfig` reads it from git),
 * or null when it is unknown.
 */
export function parseConfig(source: unknown, repository: string | null = null): ShipConfig {
	if (!isObject(source)) {
		throw new ConfigError(`${configFileName}: "ship" must be an object.`);
	}

	onlyKnownKeys(source, shipKeys, '');
	const changelog = section(source, 'changelog');
	onlyKnownKeys(changelog, Object.keys(defaults.changelog), 'changelog');
	const media = section(source, 'media');
	onlyKnownKeys(media, Object.keys(defaults.media), 'media');
	const releaseNote = section(source, 'releaseNote');
	onlyKnownKeys(releaseNote, Object.keys(defaults.releaseNote), 'releaseNote');

	const environments = readEnvironments(source);
	const slack = readSlack(source);
	const silent = Object.entries(environments).find(([, environment]) => environment.notify);
	if (slack === null && silent !== undefined) {
		throw new ConfigError(`${configFileName}: "ship.environments.${silent[0]}.notify" needs "ship.notify.slack".`);
	}

	return {
		envVariables: readEnvVariables(source, Object.keys(environments)),
		environments,
		changelog: {
			directory: text(changelog, 'directory', 'changelog.directory', defaults.changelog.directory),
			maxBullets: count(changelog, 'maxBullets', 'changelog.maxBullets', defaults.changelog.maxBullets),
		},
		defaultBranch: text(source, 'defaultBranch', 'defaultBranch', defaults.defaultBranch),
		media: {
			maxClipBytes: count(media, 'maxClipBytes', 'media.maxClipBytes', defaults.media.maxClipBytes),
			maxFiles: count(media, 'maxFiles', 'media.maxFiles', defaults.media.maxFiles),
			maxImageBytes: count(media, 'maxImageBytes', 'media.maxImageBytes', defaults.media.maxImageBytes),
		},
		notify: { slack },
		releaseNote: {
			maxBulletLength: count(
				releaseNote,
				'maxBulletLength',
				'releaseNote.maxBulletLength',
				defaults.releaseNote.maxBulletLength,
			),
			maxBullets: count(releaseNote, 'maxBullets', 'releaseNote.maxBullets', defaults.releaseNote.maxBullets),
			maxHeadlineLength: count(
				releaseNote,
				'maxHeadlineLength',
				'releaseNote.maxHeadlineLength',
				defaults.releaseNote.maxHeadlineLength,
			),
		},
		repository: repository ?? 'unknown/repository',
		screenshots: readScreenshots(source),
		skills: { folders: readFolders(source) },
		riskyFiles: readRiskyFiles(source),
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
			? `No environments in ${configFileName}. Add one under ship.environments, such as production: { name: 'example.com', deploy: 'npm run deploy' }.`
			: `Unknown environment "${key}". Use ${known.join(' or ')}.`,
	);
}

/** An error's message, or the value as text. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
