import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** One place an app deploys to, keyed by the name used on the command line. */
export interface Site {
	/** Whether a deploy of this site posts to Slack. */
	readonly announce: boolean;
	/**
	 * Shell command that deploys this site, run by `owvy-ship deploy`, such
	 * as `npm run deploy -- app`. Null when the site is deployed some other way.
	 */
	readonly deploy: string | null;
	/** How people know it, such as `karamelo.app`. */
	readonly name: string;
}

/** Where `owvy-ship screenshot` opens pages. */
export interface ScreenshotSettings {
	/** Base URL of the app running locally. */
	readonly baseUrl: string;
	/** Chromium to use instead of Playwright's own, or null. */
	readonly chromiumPath: string | null;
	/** Other base URLs by name, for apps with several hosts (`--host staff`). */
	readonly hosts: Readonly<Record<string, string>>;
	/** A CSS selector for loading placeholders; the shot waits until none is left. */
	readonly loadingSelector: string | null;
}

/** The `ship` settings of `owvy.config.ts`, with defaults filled in. */
export interface ShipConfig {
	readonly changelog: {
		/** Folder holding `HISTORY.md`, `pending/` and `media/`. */
		readonly directory: string;
		/** Most bullets a fragment may have at review time. */
		readonly maxBullets: number;
	};
	/** The default branch deploys ship from. */
	readonly mainBranch: string;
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
	/** `owner/name` on GitHub. */
	readonly repository: string;
	readonly screenshots: ScreenshotSettings;
	readonly sites: Readonly<Record<string, Site>>;
	/** Where the agent skills are installed, relative to the repository. */
	readonly skills: { readonly folders: readonly string[] };
	/**
	 * Git pathspecs whose added files `owvy-ship pending` calls out, by
	 * label, such as `{ migrations: 'prisma/migrations/*\/migration.sql' }`.
	 */
	readonly watch: Readonly<Record<string, string>>;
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
	readonly mainBranch?: string;
	readonly media?: Partial<ShipConfig['media']>;
	readonly notify?: { readonly slack?: Partial<SlackSettings> };
	readonly releaseNote?: Partial<ShipConfig['releaseNote']>;
	/** `owner/name` on GitHub; read from the `origin` remote when left out. */
	readonly repository?: string;
	readonly screenshots?: Partial<ScreenshotSettings>;
	readonly sites?: Readonly<Record<string, Partial<Site>>>;
	readonly skills?: { readonly folders?: readonly string[] };
	readonly watch?: Readonly<Record<string, string>>;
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

/** The config file `loadConfig` reads first, at the repository root. */
export const configFileName = 'owvy.config.ts';

/** Every name `loadConfig` looks for, in order. */
const configFileNames = [configFileName, 'owvy.config.mts', 'owvy.config.js', 'owvy.config.mjs'];

const defaults = {
	changelog: { directory: 'changelog', maxBullets: 5 },
	mainBranch: 'main',
	media: { maxClipBytes: 5_000_000, maxFiles: 3, maxImageBytes: 1_000_000 },
	releaseNote: { maxBulletLength: 100, maxBullets: 3, maxHeadlineLength: 60 },
	slack: { channel: '#release', token: 'env:SLACK_BOT_TOKEN' },
} as const;

/** Where agent skills go unless `ship.skills.folders` says otherwise. */
export const defaultSkillFolders: readonly string[] = ['.claude/skills', '.agents/skills'];

/** How a secret reference may start: 1Password, an environment variable, or a command. */
const secretPrefixes = ['op://', 'env:', 'cmd:'] as const;

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

class ConfigError extends Error {
	override readonly name = 'ConfigError';
}

function section(source: Json, key: string): Json {
	const value = source[key];
	if (value === undefined) {
		return {};
	}

	if (!isObject(value)) {
		throw new ConfigError(`${configFileName}: "ship.${key}" must be an object.`);
	}

	return value;
}

function text(source: Json, key: string, where: string, fallback: string): string {
	const value = source[key] ?? fallback;
	if (typeof value !== 'string' || value.trim() === '') {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a non-empty string.`);
	}

	return value;
}

function count(source: Json, key: string, where: string, fallback: number): number {
	const value = source[key] ?? fallback;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a whole number of at least 1.`);
	}

	return value;
}

function optionalText(source: Json, key: string, where: string): string | null {
	const value = source[key] ?? null;
	if (value !== null && (typeof value !== 'string' || value.trim() === '')) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a non-empty string or null.`);
	}

	return value;
}

function readScreenshots(source: Json): ScreenshotSettings {
	const screenshots = section(source, 'screenshots');
	const hosts: Record<string, string> = {};
	const entries = Object.entries(section(screenshots, 'hosts'));
	for (const [name, value] of entries) {
		hosts[name] = text({ value }, 'value', `screenshots.hosts.${name}`, '');
	}

	return {
		baseUrl: text(screenshots, 'baseUrl', 'screenshots.baseUrl', 'http://localhost:3000'),
		chromiumPath: optionalText(screenshots, 'chromiumPath', 'screenshots.chromiumPath'),
		hosts,
		loadingSelector: optionalText(screenshots, 'loadingSelector', 'screenshots.loadingSelector'),
	};
}

function readSlack(source: Json): SlackSettings | null {
	const notify = section(source, 'notify');
	if (notify['slack'] === undefined || notify['slack'] === null) {
		return null;
	}

	const slack = section(notify, 'slack');
	const token = text(slack, 'token', 'notify.slack.token', defaults.slack.token);
	if (secretPrefixes.every((prefix) => !token.startsWith(prefix))) {
		throw new ConfigError(`${configFileName}: "ship.notify.slack.token" must start with ${secretPrefixes.join(', ')}.`);
	}

	return { channel: text(slack, 'channel', 'notify.slack.channel', defaults.slack.channel), token };
}

function readWatch(source: Json): Record<string, string> {
	const watch: Record<string, string> = {};
	const entries = Object.entries(section(source, 'watch'));
	for (const [label, value] of entries) {
		watch[label] = text({ value }, 'value', `watch.${label}`, '');
	}

	return watch;
}

function readFolders(source: Json): string[] {
	const value = section(source, 'skills')['folders'] ?? defaultSkillFolders;
	if (!Array.isArray(value) || value.some((folder) => typeof folder !== 'string' || folder === '')) {
		throw new ConfigError(`${configFileName}: "ship.skills.folders" must be a list of folders.`);
	}

	return value.filter((folder) => typeof folder === 'string');
}

function readSites(source: Json): Record<string, Site> {
	const sites: Record<string, Site> = {};
	const entries = Object.entries(section(source, 'sites'));
	for (const [key, value] of entries) {
		if (!/^[\w-]+$/.test(key)) {
			throw new ConfigError(`${configFileName}: ship.sites "${key}" may only use letters, digits, "-" and "_".`);
		}

		const site = isObject(value) ? value : {};
		const announce = site['announce'] ?? false;
		if (typeof announce !== 'boolean') {
			throw new ConfigError(`${configFileName}: "ship.sites.${key}.announce" must be true or false.`);
		}

		sites[key] = {
			announce,
			deploy: optionalText(site, 'deploy', `sites.${key}.deploy`),
			name: text(site, 'name', `sites.${key}.name`, key),
		};
	}

	return sites;
}

/**
 * Checks the `ship` section of `owvy.config.ts` and fills in its defaults.
 * `repository` is used when the section names none (`loadConfig` reads it
 * from git).
 */
export function parseConfig(source: unknown, repository = '-'): ShipConfig {
	if (!isObject(source)) {
		throw new ConfigError(`${configFileName}: "ship" must be an object.`);
	}

	const changelog = section(source, 'changelog');
	const media = section(source, 'media');
	const releaseNote = section(source, 'releaseNote');
	if ('slack' in source || 'migrations' in source) {
		throw new ConfigError(
			`${configFileName}: "ship.slack" is now "ship.notify.slack", and "ship.migrations" is now "ship.watch.migrations".`,
		);
	}

	const named = text(source, 'repository', 'repository', repository);
	if (!/^[\w.-]+\/[\w.-]+$/.test(named)) {
		throw new ConfigError(`${configFileName}: "ship.repository" must be "owner/name" on GitHub (found "${named}").`);
	}

	const sites = readSites(source);
	const slack = readSlack(source);
	const silent = Object.entries(sites).find(([, site]) => site.announce);
	if (slack === null && silent !== undefined) {
		throw new ConfigError(`${configFileName}: "ship.sites.${silent[0]}.announce" needs "ship.notify.slack".`);
	}

	return {
		changelog: {
			directory: text(changelog, 'directory', 'changelog.directory', defaults.changelog.directory),
			maxBullets: count(changelog, 'maxBullets', 'changelog.maxBullets', defaults.changelog.maxBullets),
		},
		mainBranch: text(source, 'mainBranch', 'mainBranch', defaults.mainBranch),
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
		repository: named,
		screenshots: readScreenshots(source),
		sites,
		skills: { folders: readFolders(source) },
		watch: readWatch(source),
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
 * (22.18 or later). `originUrl` reads the `origin` remote, for the
 * repository when the section names none.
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

	const named = isObject(ship) ? ship['repository'] : undefined;
	const repository = named === undefined ? repositoryFromRemote(await readOrEmpty(originUrl)) : null;
	return parseConfig(ship, repository ?? undefined);
}

/** What `read` resolves to, or '' when it fails. */
export async function readOrEmpty(read: () => Promise<string>): Promise<string> {
	try {
		return await read();
	} catch {
		return '';
	}
}

/** The site called `key`, or an error naming the ones there are. */
export function findSite(config: ShipConfig, key: string): Site {
	const site = config.sites[key];
	if (site !== undefined) {
		return site;
	}

	const known = Object.keys(config.sites);
	throw new ConfigError(
		known.length === 0
			? `No sites in ${configFileName}. Add one under ship.sites, such as app: { name: 'example.com', announce: true }.`
			: `Unknown site "${key}". Use ${known.join(' or ')}.`,
	);
}

/** An error's message, or the value as text. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
