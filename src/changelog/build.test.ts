import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';
import { buildChangelog } from './build.js';

const repo = useTestRepo();

describe('changelog build', () => {
	it('builds HISTORY.md from merged fragments and keeps open ones', async () => {
		const run = repo.context();
		const pulls = async (_repository: string, number: number) => ({
			merged: number !== 9,
			mergedAt: number === 9 ? null : '2026-12-01T10:00:00Z',
			title: `Change ${number}`,
		});
		expect(await main(['init'], run)).toBe(0);
		await buildChangelog(run, [], pulls);
		expect(run.output.at(-1)).toBe('No pending changelog fragments.');

		repo.write('changelog/pending/8.md', '- Added a page.\n');
		repo.write('changelog/pending/9.md', '- Still open.\n');
		await expect(buildChangelog(run, ['7'], pulls)).rejects.toThrow('No fragment in changelog/pending/ for #7.');
		await expect(buildChangelog(run, ['--all'], pulls)).rejects.toThrow('Unknown flag --all. It takes: --dry-run.');
		await expect(buildChangelog(run, ['latest'], pulls)).rejects.toThrow('Usage: owvy-ship changelog build');
		await buildChangelog(run, ['--dry-run'], pulls);
		expect(run.output.slice(-3)).toStrictEqual([
			'Skipped #9: not merged.',
			'Recorded #8.',
			'Dry run: no files changed.',
		]);
		expect(existsSync(path.join(repo.root(), 'changelog/pending/8.md'))).toBe(true);

		await buildChangelog(run, [], pulls);
		const history = readFileSync(path.join(repo.root(), 'changelog/HISTORY.md'), 'utf8');
		expect(history).toContain('## 2026-12-01\n\n### [Change 8](https://github.com/acme/app/pull/8)\n\n- Added a page.');
		expect(existsSync(path.join(repo.root(), 'changelog/pending/8.md'))).toBe(false);
		expect(existsSync(path.join(repo.root(), 'changelog/pending/9.md'))).toBe(true);
	});
});
