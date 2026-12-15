import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { Env } from './secrets.js';

import { request } from './http.js';
import { isRecord, nonEmpty } from './json.js';

const run = promisify(execFile);

/** A pull request as the changelog build needs it. */
export interface PullRequest {
	readonly merged: boolean;
	/** ISO time of the merge, or null while open. */
	readonly mergedAt: string | null;
	readonly title: string;
}

/** A token for GitHub's API: GITHUB_TOKEN, else the GitHub CLI's login, else none. */
export async function githubToken(env: Env): Promise<string | undefined> {
	const token = nonEmpty(env['GITHUB_TOKEN']);
	if (token !== undefined) {
		return token;
	}

	try {
		return (await run('gh', ['auth', 'token'], { env })).stdout.trim();
	} catch {
		return undefined;
	}
}

/** A pull request's title and merge state from GitHub. */
export async function fetchPull(
	repository: string,
	number: number,
	options: { readonly fetch: typeof fetch; readonly token: string | undefined },
): Promise<PullRequest> {
	const response = await request(
		options.fetch,
		`https://api.github.com/repos/${repository}/pulls/${number}`,
		{
			headers: {
				accept: 'application/vnd.github+json',
				'x-github-api-version': '2022-11-28',
				...(options.token !== undefined && { authorization: `Bearer ${options.token}` }),
			},
		},
		{ idempotent: true },
	);
	if (!response.ok) {
		throw new Error(`GitHub returned ${response.status} while reading #${number}.`);
	}

	const pull: unknown = await response.json();
	if (!isRecord(pull) || typeof pull['title'] !== 'string' || typeof pull['merged'] !== 'boolean') {
		throw new TypeError(`GitHub returned unexpected data for #${number}.`);
	}

	return { merged: pull['merged'], mergedAt: nonEmpty(pull['merged_at']) ?? null, title: pull['title'] };
}
