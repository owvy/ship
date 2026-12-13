import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { EnvTarget, EnvValue, PluginContext, RemoteVariable } from '../env/plugin.js';

/** Which Vercel project, and which of its environments each of yours is. */
export interface VercelOptions {
	/**
	 * Vercel's environment per environment key, such as `{ demo: 'preview' }`.
	 * `production`, `preview` and `development` map to themselves.
	 */
	readonly environments?: Readonly<Record<string, string>>;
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
 * Writes variables to a Vercel project with its REST API. Each value goes to
 * one Vercel environment; secrets are stored as `sensitive` (unreadable
 * afterwards), the rest as `encrypted`. A variable shared by several
 * environments or tied to a Git branch is left alone, since changing it
 * would change more than asked. Nothing is ever deleted.
 */
const ownEnvironments: Readonly<Record<string, string>> = {
	development: 'development',
	preview: 'preview',
	production: 'production',
};

export function vercel(options: VercelOptions = {}): EnvTarget {
	const targetFor = (environment: string): string => {
		const target = options.environments?.[environment] ?? ownEnvironments[environment];
		if (target === undefined) {
			throw new Error(`vercel() has no Vercel environment for "${environment}". Add it to environments.`);
		}

		return target;
	};

	const request = async (context: PluginContext, method: string, suffix: string, body?: unknown): Promise<unknown> => {
		const project = await readProject(options, context.rootDirectory);
		const token = await context.readSecret(options.token ?? 'env:VERCEL_TOKEN');
		const version = method === 'PATCH' ? 'v9' : 'v10';
		const url = new URL(
			`https://api.vercel.com/${version}/projects/${encodeURIComponent(project.projectId)}/env${suffix}`,
		);
		if (project.teamId !== null) {
			url.searchParams.set('teamId', project.teamId);
		}

		const response = await context.fetch(url, {
			...(body !== undefined && { body: JSON.stringify(body) }),
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			method,
		});
		if (!response.ok) {
			throw new Error(`Vercel ${method} ${url.pathname} answered ${response.status}: ${await response.text()}`);
		}

		return response.json();
	};

	return {
		create: async (context, environment, values) => {
			const target = targetFor(environment);
			await request(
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
		list: async (context, environment): Promise<RemoteVariable[]> => {
			const target = targetFor(environment);
			return envsOf(await request(context, 'GET', ''))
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
		update: async (context, _environment, values) => {
			for (const value of values) {
				if (value.id === null) {
					throw new Error(`Vercel gave no id for ${value.variable.key}.`);
				}

				await request(context, 'PATCH', `/${encodeURIComponent(value.id)}`, { value: value.value });
			}
		},
	};
}
