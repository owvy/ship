import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';
import { buildChangelog } from './build.js';

const repo = useTestRepo();

describe('changelog check', () => {
	it("checks a pull request's fragment, other fragments and media", async () => {
		const run = repo.context();
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Missing changelog/pending/7.md');

		repo.write('changelog/pending/7.md', '- Added a page.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('changelog/pending/7.md is valid.');

		repo.write('changelog/pending/6.md', '- Not mine.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('- changelog/pending/6.md');

		rmSync(path.join(repo.root(), 'changelog/pending/6.md'));
		repo.write('changelog/media/7/notes.txt', 'x');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain("changelog/media/7/ can't be posted:");
	});

	it('refuses changelog files that link outside the repository', async () => {
		const run = repo.context();
		const outside = path.join(path.dirname(repo.root()), 'id_ed25519');
		writeFileSync(outside, 'PRIVATE KEY');
		repo.write('changelog/pending/7.md', '- Added a page.\n');
		mkdirSync(path.join(repo.root(), 'changelog/media/7'), { recursive: true });
		symlinkSync(outside, path.join(repo.root(), 'changelog/media/7/shot.png'));
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('- shot.png is a link to something outside the repository');

		rmSync(path.join(repo.root(), 'changelog/media/7'), { recursive: true });
		symlinkSync(path.dirname(repo.root()), path.join(repo.root(), 'changelog/media/7'));
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('- changelog/media/7 is a link to something outside the repository');

		rmSync(path.join(repo.root(), 'changelog/pending/7.md'));
		symlinkSync(outside, path.join(repo.root(), 'changelog/pending/7.md'));
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'changelog/pending/7.md is a link to something outside the repository; commit the file itself.',
		);
		await expect(
			buildChangelog(run, ['7'], async () => ({ merged: true, mergedAt: null, title: 'x' })),
		).rejects.toThrow('is a link to something outside the repository');
	});
});
