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

	it('says how to call it and what is wrong with a fragment', async () => {
		const run = repo.context();
		for (const call of [
			['changelog', 'check'],
			['changelog', 'check', 'seven'],
		]) {
			expect(await main(call, run)).toBe(1);
			expect(run.errors.at(-1)).toBe('Usage: owvy-ship changelog check <pr-number> [base] [head]');
		}

		repo.write('changelog/pending/7.md', 'A paragraph.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'changelog/pending/7.md is invalid:\n- Only "- " summary bullets are allowed; found: A paragraph.',
		);
	});

	it('lists other fragments in order, with the fetch hint only for the default base', async () => {
		const run = repo.context();
		repo.write('changelog/pending/7.md', '- Mine.\n');
		repo.write('changelog/pending/9.md', '- Committed, not mine.\n');
		repo.commit('Change 9');
		repo.write('changelog/pending/5.md', '- New, not mine.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			[
				'Only changelog/pending/7.md may change under changelog/pending/. Undo the change to:',
				'- changelog/pending/5.md',
				'- changelog/pending/9.md',
				'If origin/main is out of date, run git fetch first.',
			].join('\n'),
		);

		// In CI: base and head are given, so only committed changes count and no hint is needed.
		expect(await main(['changelog', 'check', '7', 'origin/main', 'HEAD'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'Only changelog/pending/7.md may change under changelog/pending/. Undo the change to:\n- changelog/pending/9.md',
		);

		expect(await main(['changelog', 'check', '7', 'nowhere'], run)).toBe(1);
		expect(run.errors.at(-1)).toMatch(/^Couldn't compare with nowhere\.\n/);
		repo.sh('update-ref', '-d', 'refs/remotes/origin/main');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toMatch(
			/^Couldn't compare with origin\/main\. If origin\/main is out of date, run git fetch first\.\n/,
		);
	});

	it('counts three pictures and a release note, leaves out hidden files, and checks the note', async () => {
		const run = repo.context();
		repo.write('changelog/pending/7.md', '- Added a page.\n');
		for (const name of ['a.png', 'b.png', 'c.png', '.DS_Store']) {
			repo.write(`changelog/media/7/${name}`, 'x');
		}

		repo.write('changelog/media/7/release.md', '# Pages\n- Add a page\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(0);

		repo.write('changelog/media/7/release.md', 'Just words\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			[
				"changelog/media/7/ can't be posted:",
				'- release.md: Use an optional "# Headline" first, then "- " bullets; found: Just words',
				'- release.md: Add a headline or at least one bullet.',
			].join('\n'),
		);
	});
});
