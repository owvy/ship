import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { EnvTarget, EnvValue, PluginContext, RemoteVariable } from '../keys/plugin.js';

import { request } from '../lib/http.js';
import { isRecord, type Json, nonEmpty } from '../lib/json.js';
import { once } from '../lib/once.js';

/**
 * Variables Vercel writes to a project itself when a Blob store is
 * connected. They aren't the app's keys, nor leftovers, so sync never lists
 * them as unknown.
 */
const vercelManagedKeys = ['BLOB_READ_WRITE_TOKEN', 'BLOB_STORE_ID', 'BLOB_WEBHOOK_PUBLIC_KEY'] as const;

/** Which Vercel project and environment. */
export interface VercelOptions {
	/** The Vercel environment: `production`, `preview` or `development`. */
	readonly environment: string;
	/**
	 * More variables Vercel adds itself, which sync doesn't list as unknown.
	 * The Blob store's (`vercelManagedKeys`) are always left out.
	 */
	readonly ignore?: readonly string[];
	/** Default: `VERCEL_PROJECT_ID`, else the project `vercel link` saved in `.vercel/`. */
	readonly projectId?: string;
	/**
	 * Keys whose value stays readable in Vercel's dashboard: names, or a
	 * prefix ending in `*`. Default `['NEXT_PUBLIC_*']`, the keys Next.js puts
	 * in the browser anyway. Every other key is stored as sensitive, which
	 * nobody can read back (1Password still has it).
	 */
	readonly readable?: readonly string[];
	/** Default: `VERCEL_ORG_ID`, else the one `vercel link` saved. */
	readonly teamId?: string;
	/** A secret reference to a Vercel token. Default: `VERCEL_TOKEN`, else your `vercel login`. */
	readonly token?: string;
}

/** Where the Vercel CLI keeps its sign-in (auth.json) on each system. */
function cliDataFolders(env: PluginContext['env']): string[] {
	const home = os.homedir();
	const inside = (folder: string | undefined): string[] =>
		folder === undefined ? [] : [path.join(folder, 'com.vercel.cli')];
	return [
		...inside(nonEmpty(env['XDG_DATA_HOME'])),
		...inside(path.join(home, 'Library', 'Application Support')),
		...inside(path.join(home, '.local', 'share')),
		...inside(nonEmpty(env['APPDATA'])),
		path.join(home, '.vercel'),
	];
}

/** The token in one auth.json, or undefined. Its text is never put in an error: it holds the token. */
async function tokenIn(file: string): Promise<string | undefined> {
	try {
		const saved: unknown = JSON.parse(await readFile(file, 'utf8'));
		return isRecord(saved) ? nonEmpty(saved['token']) : undefined;
	} catch {
		return undefined;
	}
}

/** The token `vercel login` saved. `vercel whoami` goes first, so a signed-out CLI stops here and an expiring session is renewed. */
async function cliToken(context: PluginContext): Promise<string> {
	try {
		await context.exec('vercel', ['whoami']);
	} catch (error) {
		const missing = isRecord(error) && error['code'] === 'ENOENT';
		throw new Error(
			missing
				? 'The Vercel CLI is not installed. Install it (npm install -g vercel) and run `vercel login`, or set VERCEL_TOKEN.'
				: 'Sign in to Vercel with `vercel login`, or set VERCEL_TOKEN.',
			{ cause: error },
		);
	}

	const tokens = await Promise.all(
		cliDataFolders(context.env).map(async (folder) => tokenIn(path.join(folder, 'auth.json'))),
	);
	const token = tokens.find((each) => each !== undefined);
	if (token !== undefined) {
		return token;
	}

	throw new Error("Could not find the Vercel CLI's sign-in. Run `vercel login`, or set VERCEL_TOKEN.");
}

/** The token from `options.token`, else `VERCEL_TOKEN`, else the Vercel CLI's sign-in. */
async function readToken(context: PluginContext, reference: string | undefined): Promise<string> {
	return reference !== undefined
		? context.readSecret(reference)
		: (nonEmpty(context.env['VERCEL_TOKEN']) ?? cliToken(context));
}

interface Project {
	readonly projectId: string;
	readonly teamId: string | null;
}

interface VercelEnv {
	readonly gitBranch: string | null;
	readonly id: string | null;
	readonly key: string;
	readonly targets: readonly string[];
	readonly updatedAt: Date | null;
}

async function readJson(file: string): Promise<Json> {
	if (!existsSync(file)) {
		return {};
	}

	const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
	return isRecord(parsed) ? parsed : {};
}

/** The variables in a `GET /v10/projects/:id/env` answer. */
function envsOf(answer: unknown): VercelEnv[] {
	const list: unknown = isRecord(answer) ? answer['envs'] : undefined;
	const entries: readonly unknown[] = Array.isArray(list) ? list : [];
	return entries.filter(isRecord).flatMap((entry): VercelEnv[] => {
		const key = nonEmpty(entry['key']);
		const target: unknown = entry['target'];
		const targets: readonly unknown[] = Array.isArray(target) ? target : [target];
		return key === undefined
			? []
			: [
					{
						gitBranch: nonEmpty(entry['gitBranch']) ?? null,
						id: nonEmpty(entry['id']) ?? null,
						key,
						targets: targets.filter((name) => typeof name === 'string'),
						updatedAt: typeof entry['updatedAt'] === 'number' ? new Date(entry['updatedAt']) : null,
					},
				];
	});
}

/**
 * Vercel's error code and message, never the raw body: an answer to a
 * request that carried values must not print them.
 */
async function vercelError(response: Response): Promise<string> {
	try {
		const answer: unknown = await response.json();
		const error: unknown = isRecord(answer) ? answer['error'] : undefined;
		if (isRecord(error)) {
			return [nonEmpty(error['code']), nonEmpty(error['message'])]
				.filter((part) => part !== undefined)
				.join(': ')
				.slice(0, 300);
		}
	} catch {
		// Not JSON: say nothing more than the status.
	}

	return 'no error details';
}

const comment = (value: EnvValue): Record<string, string> =>
	value.variable.note === null ? {} : { comment: value.variable.note.slice(0, 500) };

/** The project from the options, the environment, or what `vercel link` (or `vercel link --repo`) saved. */
async function readProject(options: VercelOptions, context: PluginContext): Promise<Project> {
	const { env, rootDirectory } = context;
	const linked = await readJson(path.join(rootDirectory, '.vercel', 'project.json'));
	const repo = await readJson(path.join(rootDirectory, '.vercel', 'repo.json'));
	const list: unknown = repo['projects'];
	const projects: readonly unknown[] = Array.isArray(list) ? list : [];
	const root = projects.filter(isRecord).find((project) => project['directory'] === '.') ?? {};
	const projectId =
		options.projectId ?? nonEmpty(env['VERCEL_PROJECT_ID']) ?? nonEmpty(linked['projectId']) ?? nonEmpty(root['id']);
	if (projectId === undefined) {
		throw new Error('No Vercel project: run `vercel link`, set VERCEL_PROJECT_ID, or pass projectId to vercel().');
	}

	const teamId =
		options.teamId ?? nonEmpty(env['VERCEL_ORG_ID']) ?? nonEmpty(linked['orgId']) ?? nonEmpty(root['orgId']);
	return { projectId, teamId: teamId?.startsWith('team_') === true ? teamId : null };
}

/** Why sync must leave a variable alone: changing it would change more than this environment. */
function lockedBecause(entry: VercelEnv): string | null {
	if (entry.gitBranch !== null) {
		return `only for Git branch ${entry.gitBranch}`;
	}

	return entry.targets.length > 1 ? `shared by ${entry.targets.join(', ')}` : null;
}

/** Whether `key` matches one of `patterns`: a name, or a prefix ending in `*`. */
const matches = (key: string, patterns: readonly string[]): boolean =>
	patterns.some((pattern) => (pattern.endsWith('*') ? key.startsWith(pattern.slice(0, -1)) : key === pattern));

/** The keys that stay readable when `readable` is left out: they end up in the browser anyway. */
const publicKeys = ['NEXT_PUBLIC_*'];

/**
 * Writes an environment's keys to one Vercel environment of a project with
 * the REST API, as `sensitive` (unreadable afterwards) unless `readable`
 * names them (by default `NEXT_PUBLIC_*`). Vercel's development environment can't hold sensitive values,
 * so there every key is `encrypted`. A variable shared by several
 * environments or tied to a Git branch is left alone, since changing it
 * would change more than asked. Nothing is ever deleted.
 */
export function vercel(options: VercelOptions): EnvTarget {
	const target = options.environment;
	// Read once: a deploy lists the variables early and writes them after the long checks, when 1Password may be locked again.
	const token = once(readToken);

	const callVercel = async (
		context: PluginContext,
		method: string,
		suffix: string,
		body?: unknown,
	): Promise<unknown> => {
		const project = await readProject(options, context);
		const bearer = await token(context, options.token);
		const version = method === 'PATCH' ? 'v9' : 'v10';
		const query = project.teamId === null ? '' : `?${new URLSearchParams({ teamId: project.teamId }).toString()}`;
		const url = new URL(
			`https://api.vercel.com/${version}/projects/${encodeURIComponent(project.projectId)}/env${suffix}${query}`,
		);

		// A list or a new value is safe to send twice; a create is not (the second would fail as a duplicate).
		const response = await request(
			context.fetch,
			url,
			{
				...(body !== undefined && { body: JSON.stringify(body) }),
				headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
				method,
			},
			{ idempotent: method !== 'POST' },
		);
		if (!response.ok) {
			throw new Error(`Vercel ${method} ${url.pathname} answered ${response.status}: ${await vercelError(response)}`);
		}

		return response.json();
	};

	return {
		create: async (context, values) => {
			await callVercel(
				context,
				'POST',
				'',
				values.map((value) => ({
					...comment(value),
					key: value.variable.key,
					target: [target],
					type:
						target === 'development' || matches(value.variable.key, options.readable ?? publicKeys)
							? 'encrypted'
							: 'sensitive',
					value: value.value,
				})),
			);
		},
		list: async (context): Promise<RemoteVariable[]> => {
			return envsOf(await callVercel(context, 'GET', ''))
				.filter((entry) => entry.targets.includes(target))
				.map((entry) => ({
					id: entry.id,
					key: entry.key,
					lockedBecause: lockedBecause(entry),
					writtenAt: entry.updatedAt,
				}));
		},
		ignore: [...vercelManagedKeys, ...(options.ignore ?? [])],
		name: 'Vercel',
		update: async (context, values) => {
			for (const value of values) {
				if (value.id === null) {
					throw new Error(`Vercel gave no id for ${value.variable.key}.`);
				}

				await callVercel(context, 'PATCH', `/${encodeURIComponent(value.id)}`, { value: value.value });
			}
		},
	};
}
