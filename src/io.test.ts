import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parseConfig } from './config.js';
import { fetchPull, type Git, githubToken, maskSecret, readSecret, readShipped, readSinceLastDeploy } from './io.js';

const reply = (status: number, body: unknown) => async () => Response.json(body, { status });

describe('readSecret', () => {
	it('reads env: and cmd: references', async () => {
		vi.stubEnv('OWVY_SHIP_TEST_TOKEN', 'from-env');
		await expect(readSecret('env:OWVY_SHIP_TEST_TOKEN')).resolves.toBe('from-env');
		await expect(readSecret('cmd:echo " from-command "')).resolves.toBe('from-command');
		await expect(readSecret('env:OWVY_SHIP_NOT_SET')).rejects.toThrow('OWVY_SHIP_NOT_SET is not set.');
		await expect(readSecret('cmd:exit 3')).rejects.toThrow(/Could not read a secret with `exit 3`/);
	});

	it('hides each secret in GitHub Actions logs, and prints nothing elsewhere', async () => {
		const written: string[] = [];
		vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
			written.push(String(text));
			return true;
		});
		vi.stubEnv('GITHUB_ACTIONS', '');
		maskSecret('quiet');
		expect(written).toStrictEqual([]);
		vi.stubEnv('GITHUB_ACTIONS', 'true');
		vi.stubEnv('OWVY_SHIP_TEST_TOKEN', 'line one\n\nline two');
		await expect(readSecret('env:OWVY_SHIP_TEST_TOKEN')).resolves.toBe('line one\n\nline two');
		expect(written).toStrictEqual(['::add-mask::line one\n', '::add-mask::line two\n']);
		vi.restoreAllMocks();
	});

	it('names the reference when 1Password can’t read it', async () => {
		vi.stubEnv('PATH', '/nonexistent');
		await expect(readSecret('op://Vault/Item/field')).rejects.toThrow(
			/^Could not read op:\/\/Vault\/Item\/field from 1Password: /,
		);
	});
});

describe('githubToken', () => {
	it('prefers GITHUB_TOKEN, and is undefined without it or the GitHub CLI', async () => {
		vi.stubEnv('GITHUB_TOKEN', 'from-env');
		await expect(githubToken()).resolves.toBe('from-env');
		vi.stubEnv('GITHUB_TOKEN', '');
		vi.stubEnv('PATH', '/nonexistent');
		await expect(githubToken()).resolves.toBeUndefined();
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

describe('readShipped', () => {
	const root = { path: '' };

	beforeEach(() => {
		root.path = mkdtempSync(path.join(tmpdir(), 'owvy-ship-io-'));
	});

	afterEach(() => {
		rmSync(root.path, { force: true, recursive: true });
	});

	function save(relative: string, content: string | Uint8Array): void {
		mkdirSync(path.dirname(path.join(root.path, relative)), { recursive: true });
		writeFileSync(path.join(root.path, relative), content);
	}

	it('reads each pull request’s media, and leaves out what breaks the limits with a warning', async () => {
		save('changelog/media/1/release.md', '# New page\n\n- One.\n');
		save('changelog/media/1/a.png', new Uint8Array(10));
		save('changelog/media/2/release.md', 'no headline');
		save('changelog/media/2/a.png', new Uint8Array(2_000_000));
		save('../secret-key', 'PRIVATE KEY');
		mkdirSync(path.join(root.path, 'changelog/media/4'), { recursive: true });
		symlinkSync(path.join(root.path, '../secret-key'), path.join(root.path, 'changelog/media/4/shot.png'));
		const warnings: string[] = [];
		const since = {
			commits: [
				{ date: '2026-12-01', sha: 'a', subject: 'Add a page (#1)' },
				{ date: '2026-12-01', sha: 'b', subject: 'Big picture (#2)' },
				{ date: '2026-12-01', sha: 'c', subject: 'No media (#3)' },
				{ date: '2026-12-01', sha: 'e', subject: 'A link to a key (#4)' },
				{ date: '2026-12-01', sha: 'd', subject: 'Direct commit' },
			],
			deployed: null,
			onMain: true,
			tag: 'deploy/app/2026-11-30-000000',
			watchedChanges: [],
		};
		const shipped = await readShipped(root.path, parseConfig({}, 'acme/app'), since, (warning) => {
			warnings.push(warning);
		});
		expect(shipped.otherCommits).toBe(1);
		expect(
			shipped.pullRequests.map(({ files, note, number }) => [number, files.length, note?.headline ?? null]),
		).toStrictEqual([
			[1, 1, 'New page'],
			[2, 0, null],
			[3, 0, null],
			[4, 0, null],
		]);
		expect(warnings.toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
			expect.stringMatching(/^Not posting #2's pictures: /),
			expect.stringMatching(/^Not posting #2's release.md: /),
			"Not posting #4's media: changelog/media/4/shot.png is a link to something outside the repository; commit the file itself.",
		]);
	});
});

/** A git that knows one deploy tag, answers nothing else, and records each call. */
function fakeGit(calls: string[][]): Git {
	const replies: Readonly<Record<string, string>> = { tag: 'deploy/app/2026-12-01-000000' };
	return async (...gitArguments) => {
		calls.push(gitArguments);
		return replies[gitArguments[0] ?? ''] ?? '';
	};
}

describe('readSinceLastDeploy', () => {
	it('runs no diff when warnWhenChanged is empty, since a diff with no paths lists every file', async () => {
		const calls: string[][] = [];
		const since = await readSinceLastDeploy(fakeGit(calls), parseConfig({}, 'acme/app'), {
			head: 'HEAD',
			site: 'app',
		});
		expect(since.watchedChanges).toStrictEqual([]);
		expect(calls.map(([command]) => command)).not.toContain('diff');
	});
});
