import { fetchPull, githubToken } from './github.js';

const reply = (status: number, body: unknown) => async () => Response.json(body, { status });

describe('githubToken', () => {
	it('prefers GITHUB_TOKEN, and is undefined without it or the GitHub CLI', async () => {
		await expect(githubToken({ GITHUB_TOKEN: 'from-env' })).resolves.toBe('from-env');
		await expect(githubToken({ GITHUB_TOKEN: '', PATH: '/nonexistent' })).resolves.toBeUndefined();
	});
});

describe('fetchPull', () => {
	it('reads the title and merge state, and refuses an error or odd data', async () => {
		const merged = { merged: true, merged_at: '2026-12-01T10:00:00Z', title: 'Add a page' };
		await expect(fetchPull('acme/app', 7, { fetch: reply(200, merged), token: 't' })).resolves.toStrictEqual({
			merged: true,
			mergedAt: '2026-12-01T10:00:00Z',
			title: 'Add a page',
		});
		await expect(
			fetchPull('acme/app', 7, { fetch: reply(200, { merged: false, title: 'Open' }), token: undefined }),
		).resolves.toStrictEqual({ merged: false, mergedAt: null, title: 'Open' });
		await expect(fetchPull('acme/app', 7, { fetch: reply(404, {}), token: undefined })).rejects.toThrow(
			'GitHub returned 404 while reading #7.',
		);
		await expect(fetchPull('acme/app', 7, { fetch: reply(200, []), token: undefined })).rejects.toThrow(
			'GitHub returned unexpected data for #7.',
		);
	});
});
