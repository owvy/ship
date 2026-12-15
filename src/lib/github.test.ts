import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { requestUrl } from '../test/repo.js';
import { fetchPull, githubToken } from './github.js';

interface Sent {
	readonly headers: Headers;
	readonly url: string;
}

/** A GitHub that answers `answers` in turn and records what was sent. */
function fakeGitHub(...answers: Response[]) {
	const sent: Sent[] = [];
	const fetchFake: typeof fetch = async (input, init) => {
		sent.push({ headers: new Headers(init?.headers), url: requestUrl(input) });
		return answers.shift() ?? Response.json({}, { status: 500 });
	};
	return { fetchFake, sent };
}

describe('githubToken', () => {
	it('prefers GITHUB_TOKEN, then the GitHub CLI, and is undefined without either', async () => {
		await expect(githubToken({ GITHUB_TOKEN: 'from-env' })).resolves.toBe('from-env');
		await expect(githubToken({ GITHUB_TOKEN: '', PATH: '/nonexistent' })).resolves.toBeUndefined();

		// A gh that prints the token only for `gh auth token`, and only with the environment it was given.
		const bin = mkdtempSync(path.join(tmpdir(), 'owvy-gh-'));
		const gh = path.join(bin, 'gh');
		writeFileSync(gh, '#!/bin/sh\n[ "$1 $2" = "auth token" ] && printf \'  %s\\n\' "$FAKE_GH_TOKEN"\n');
		chmodSync(gh, 0o755);
		await expect(githubToken({ FAKE_GH_TOKEN: 'from-cli', PATH: bin })).resolves.toBe('from-cli');
	});
});

describe('fetchPull', () => {
	const merged = { merged: true, merged_at: '2026-12-01T10:00:00Z', title: 'Add a page' };

	it('reads the title and merge state, sending the token when there is one', async () => {
		const withToken = fakeGitHub(Response.json(merged));
		await expect(fetchPull('acme/app', 7, { fetch: withToken.fetchFake, token: 't' })).resolves.toStrictEqual({
			merged: true,
			mergedAt: '2026-12-01T10:00:00Z',
			title: 'Add a page',
		});
		expect(withToken.sent[0]?.url).toBe('https://api.github.com/repos/acme/app/pulls/7');
		expect(Object.fromEntries(withToken.sent[0]?.headers ?? [])).toStrictEqual({
			accept: 'application/vnd.github+json',
			authorization: 'Bearer t',
			'x-github-api-version': '2022-11-28',
		});

		const anonymous = fakeGitHub(Response.json({ merged: false, title: 'Open' }));
		await expect(fetchPull('acme/app', 8, { fetch: anonymous.fetchFake, token: undefined })).resolves.toStrictEqual({
			merged: false,
			mergedAt: null,
			title: 'Open',
		});
		expect(anonymous.sent[0]?.headers.has('authorization')).toBe(false);
	});

	it('tries a read again after a server error', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const { fetchFake, sent } = fakeGitHub(new Response('down', { status: 502 }), Response.json(merged));
		const reading = fetchPull('acme/app', 7, { fetch: fetchFake, token: undefined });
		await vi.advanceTimersByTimeAsync(1000);
		await expect(reading).resolves.toMatchObject({ title: 'Add a page' });
		expect(sent).toHaveLength(2);
		vi.useRealTimers();
	});

	it('refuses an error and data that is not a pull request', async () => {
		const read = async (answer: Response) =>
			fetchPull('acme/app', 7, { fetch: fakeGitHub(answer).fetchFake, token: undefined });
		await expect(read(Response.json({}, { status: 404 }))).rejects.toThrow('GitHub returned 404 while reading #7.');
		for (const odd of [[], { merged: true }, { title: 'No merge state' }, { merged: 'yes', title: 'T' }]) {
			await expect(read(Response.json(odd))).rejects.toThrow('GitHub returned unexpected data for #7.');
		}
	});
});
