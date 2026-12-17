import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parseConfig } from '../config/config.js';
import { readShipped } from './shipped.js';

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
			landed: null,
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

	it('reads pictures in name order without hidden files, with or without a release note', async () => {
		save('changelog/media/5/b.png', new Uint8Array([2]));
		save('changelog/media/5/a.png', new Uint8Array([1]));
		save('changelog/media/5/.DS_Store', 'finder');
		save('changelog/media/6/release.md', '# Has a headline\nand a stray line\n- See [docs](https://x.y)');
		const warnings: string[] = [];
		const since = {
			commits: [
				{ date: '2026-12-01', sha: 'a', subject: 'Pictures only (#5)' },
				{ date: '2026-12-01', sha: 'b', subject: 'A broken note (#6)' },
			],
			deployed: null,
			landed: null,
			onMain: true,
			tag: 'deploy/app/2026-11-30-000000',
			watchedChanges: [],
		};
		const shipped = await readShipped(root.path, parseConfig({}, 'acme/app'), since, (warning) => {
			warnings.push(warning);
		});
		const [pictures, broken] = shipped.pullRequests;
		expect(pictures?.files).toStrictEqual([
			{ bytes: new Uint8Array([1]), name: 'a.png' },
			{ bytes: new Uint8Array([2]), name: 'b.png' },
		]);
		expect([pictures?.note, broken?.note, broken?.files]).toStrictEqual([null, null, []]);
		expect(warnings).toStrictEqual([
			[
				"Not posting #6's release.md:",
				'Use an optional "# Headline" first, then "- " bullets; found: and a stray line',
				'Keep it plain text (no links or HTML): - See [docs](https://x.y)',
			].join(' '),
		]);
	});
});
