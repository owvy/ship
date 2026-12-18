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

const headers = (token: string | undefined): Record<string, string> => ({
	accept: 'application/vnd.github+json',
	'x-github-api-version': '2022-11-28',
	...(token !== undefined && { authorization: `Bearer ${token}` }),
});

/** Why GitHub refused, in its own words when it gives any. */
async function refusal(response: Response): Promise<string> {
	try {
		const answer: unknown = await response.json();
		const message = isRecord(answer) ? nonEmpty(answer['message']) : undefined;
		return message === undefined ? '' : ` (${message})`;
	} catch {
		return '';
	}
}

/** Posts `body` to GitHub's API at `path`, such as `repos/acme/app/deployments`, and resolves to its answer. */
export async function postToGitHub(
	path: string,
	body: unknown,
	options: { readonly fetch: typeof fetch; readonly token: string },
): Promise<unknown> {
	// Not idempotent: a second try could comment or deploy twice.
	const response = await request(options.fetch, `https://api.github.com/${path}`, {
		body: JSON.stringify(body),
		headers: { ...headers(options.token), 'content-type': 'application/json' },
		method: 'POST',
	});
	if (!response.ok) {
		throw new Error(`GitHub returned ${response.status}${await refusal(response)}.`);
	}

	return response.json();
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
		{ headers: headers(options.token) },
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
