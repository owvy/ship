import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { EnvTarget, EnvValue, PluginContext, RemoteVariable } from '../env/plugin.js';

import { request } from '../http.js';

/** Which Vercel project and environment. */
export interface VercelOptions {
	/** The Vercel environment: `production`, `preview` or `development`. */
	readonly environment: string;
	/** Variables Vercel adds itself, which sync doesn't list as unknown. */
	readonly ignore?: readonly string[];
	/** Default: `VERCEL_PROJECT_ID`, else the project `vercel link` saved in `.vercel/`. */
	readonly projectId?: string;
	/** Default: `VERCEL_ORG_ID`, else the one `vercel link` saved. */
	readonly teamId?: string;
	/** A secret reference to a Vercel token. Default `env:VERCEL_TOKEN`. */
	readonly token?: string;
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
}

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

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
		const key = text(entry['key']);
		const target: unknown = entry['target'];
		const targets: readonly unknown[] = Array.isArray(target) ? target : [target];
		return key === undefined
			? []
			: [
					{
						gitBranch: text(entry['gitBranch']) ?? null,
						id: text(entry['id']) ?? null,
						key,
						targets: targets.filter((name) => typeof name === 'string'),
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
			return [text(error['code']), text(error['message'])]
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
async function readProject(options: VercelOptions, rootDirectory: string): Promise<Project> {
	const linked = await readJson(path.join(rootDirectory, '.vercel', 'project.json'));
	const repo = await readJson(path.join(rootDirectory, '.vercel', 'repo.json'));
	const list: unknown = repo['projects'];
	const projects: readonly unknown[] = Array.isArray(list) ? list : [];
	const root = projects.filter(isRecord).find((project) => project['directory'] === '.') ?? {};
	const projectId =
		options.projectId ?? text(process.env['VERCEL_PROJECT_ID']) ?? text(linked['projectId']) ?? text(root['id']);
	if (projectId === undefined) {
		throw new Error('No Vercel project: run `vercel link`, set VERCEL_PROJECT_ID, or pass projectId to vercel().');
	}

	const teamId = options.teamId ?? text(process.env['VERCEL_ORG_ID']) ?? text(linked['orgId']) ?? text(root['orgId']);
	return { projectId, teamId: teamId?.startsWith('team_') === true ? teamId : null };
}

/**
 * Writes an environment's variables to one Vercel environment of a project
 * with the REST API; secrets are stored as `sensitive` (unreadable
 * afterwards), the rest as `encrypted`. A variable shared by several
 * environments or tied to a Git branch is left alone, since changing it
 * would change more than asked. Nothing is ever deleted.
 */
export function vercel(options: VercelOptions): EnvTarget {
	const target = options.environment;
	// Read once: a deploy lists the variables early and writes them after the long checks, when 1Password may be locked again.
	let token: Promise<string> | undefined;

	const callVercel = async (
		context: PluginContext,
		method: string,
		suffix: string,
		body?: unknown,
	): Promise<unknown> => {
		const project = await readProject(options, context.rootDirectory);
		token ??= context.readSecret(options.token ?? 'env:VERCEL_TOKEN');
		const bearer = await token;
		const version = method === 'PATCH' ? 'v9' : 'v10';
		const url = new URL(
			`https://api.vercel.com/${version}/projects/${encodeURIComponent(project.projectId)}/env${suffix}`,
		);
		if (project.teamId !== null) {
			url.searchParams.set('teamId', project.teamId);
		}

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
					type: value.variable.secret ? 'sensitive' : 'encrypted',
					value: value.value,
				})),
			);
		},
		list: async (context): Promise<RemoteVariable[]> => {
			return envsOf(await callVercel(context, 'GET', ''))
				.filter((entry) => entry.targets.includes(target))
				.map((entry) => {
					let lockedBecause: string | null = null;
					if (entry.gitBranch !== null) {
						lockedBecause = `only for Git branch ${entry.gitBranch}`;
					} else if (entry.targets.length > 1) {
						lockedBecause = `shared by ${entry.targets.join(', ')}`;
					}

					return { id: entry.id, key: entry.key, lockedBecause };
				});
		},
		ignore: options.ignore ?? [],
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
