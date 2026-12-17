import type { Git } from '../lib/git.js';

import { parseConfig } from '../config/config.js';
import { readSinceLastDeploy, sortCommitsSinceDeploy } from './since.js';

describe('sortCommitsSinceDeploy', () => {
	it('splits pull request merges from other commits', () => {
		expect(
			sortCommitsSinceDeploy([
				{ date: '2026-11-17', sha: 'c', subject: 'Add a page (#12)' },
				{ date: '2026-11-16', sha: 'b', subject: 'Hotfix' },
				{ date: '2026-11-15', sha: 'a', subject: 'Mention (#12) in the middle' },
			]),
		).toStrictEqual({
			otherCommits: [
				{ date: '2026-11-16', sha: 'b', subject: 'Hotfix' },
				{ date: '2026-11-15', sha: 'a', subject: 'Mention (#12) in the middle' },
			],
			pullRequests: [{ date: '2026-11-17', number: 12, title: 'Add a page' }],
		});
	});

	it("reads a merge commit's pull request, with its title from the body", () => {
		const date = '2026-11-17';
		const branchMerge = { date, sha: 'd', subject: "Merge branch 'main' into feature" };
		const quoted = { date, sha: 'e', subject: 'Revert "Merge pull request #15 from acme/page"' };
		expect(
			sortCommitsSinceDeploy([
				{
					body: 'Add a page\n\nWith a longer description.',
					date,
					sha: 'a',
					subject: 'Merge pull request #12 from acme/page',
				},
				{
					body: 'Fix a link (again)\r\n\r\nWindows line ends.',
					date,
					sha: 'b',
					subject: 'Merge pull request #13 from fork/fix/link',
				},
				{ date, sha: 'c', subject: 'Merge pull request #14 from acme/untitled' },
				branchMerge,
				quoted,
			]),
		).toStrictEqual({
			otherCommits: [branchMerge, quoted],
			pullRequests: [
				{ date, number: 12, title: 'Add a page' },
				{ date, number: 13, title: 'Fix a link (again)' },
				{ date, number: 14, title: 'Merge pull request #14 from acme/untitled' },
			],
		});
	});

	it("keeps a squash merge's own title, whatever its body says", () => {
		const commit = {
			body: '* Merge pull request #3 from a/b',
			date: '2026-11-17',
			sha: 'a',
			subject: 'Add a page (#12)',
		};
		expect(sortCommitsSinceDeploy([commit]).pullRequests).toStrictEqual([
			{ date: '2026-11-17', number: 12, title: 'Add a page' },
		]);
	});
});

/** A git with `tags`, answering from `replies` by command, and recording each call; `notAncestor` fails merge-base. */
function fakeGit(
	calls: string[][],
	options: {
		readonly notAncestor?: boolean;
		readonly replies?: Readonly<Record<string, string>>;
		readonly tags: string;
	},
): Git {
	return async (...gitArguments) => {
		calls.push(gitArguments);
		const [command = '', second = ''] = gitArguments;
		if (command === 'merge-base' && options.notAncestor === true) {
			throw new Error('not an ancestor');
		}

		return command === 'tag' ? options.tags : (options.replies?.[`${command} ${second}`] ?? '');
	};
}

describe('readSinceLastDeploy', () => {
	it('runs no diff when warnWhenChanged is empty, since a diff with no paths lists every file', async () => {
		const calls: string[][] = [];
		const since = await readSinceLastDeploy(
			fakeGit(calls, { tags: 'deploy/app/2026-12-01-000000' }),
			parseConfig({}, 'acme/app'),
			{ head: 'HEAD', site: 'app' },
		);
		expect(since.watchedChanges).toStrictEqual([]);
		expect(calls.map(([command]) => command)).not.toContain('diff');
	});

	it('reads the deployed commit, what came since, and whether the deploy is still on the branch', async () => {
		const calls: string[][] = [];
		const git = fakeGit(calls, {
			notAncestor: true,
			replies: {
				'diff --name-only': 'db/migrations/1.sql',
				'log -1': 'abc1234\t2026-12-01\tShip it',
				'log --first-parent':
					'def5678\t2026-12-02\tA\ttabbed subject (#7)\nLine one\n\nLine two\n\0fed8765\t2026-12-02\tHotfix\n\0',
			},
			tags: 'deploy/app/2026-12-01-000000\ndeploy/app/2026-12-02-000000',
		});
		const config = parseConfig({ defaultBranch: 'trunk', warnWhenChanged: ['db/migrations/**'] }, 'acme/app');
		const since = await readSinceLastDeploy(git, config, {
			before: 'deploy/app/2026-12-02-000000',
			head: 'origin/trunk',
			site: 'app',
		});
		expect(since).toStrictEqual({
			commits: [
				{ body: 'Line one\n\nLine two', date: '2026-12-02', sha: 'def5678', subject: 'A\ttabbed subject (#7)' },
				{ date: '2026-12-02', sha: 'fed8765', subject: 'Hotfix' },
			],
			deployed: { date: '2026-12-01', sha: 'abc1234', subject: 'Ship it' },
			landed: null,
			onMain: false,
			tag: 'deploy/app/2026-12-01-000000',
			watchedChanges: ['db/migrations/1.sql'],
		});
		const tag = 'deploy/app/2026-12-01-000000';
		expect(calls).toStrictEqual([
			['fetch', '--quiet', 'origin', 'trunk', '+refs/tags/deploy/app/*:refs/tags/deploy/app/*'],
			['tag', '--list', 'deploy/app/*'],
			['log', '-1', '--format=%H %T', tag],
			['log', '--first-parent', '--format=%H %T %P', `${tag}..origin/trunk`],
			['log', '-1', '-z', '--format=%h%x09%cd%x09%s%n%b', '--date=short', `${tag}^0`],
			['log', '--first-parent', '-z', '--format=%h%x09%cd%x09%s%n%b', '--date=short', `${tag}..origin/trunk`],
			['merge-base', '--is-ancestor', tag, 'origin/trunk'],
			['diff', '--name-only', `${tag}..origin/trunk`, '--', 'db/migrations/**'],
		]);
	});

	it('reports nothing when no deploy is recorded, or none before the one given', async () => {
		const empty = { commits: [], deployed: null, landed: null, onMain: true, tag: null, watchedChanges: [] };
		const config = parseConfig({}, 'acme/app');
		await expect(
			readSinceLastDeploy(fakeGit([], { tags: '' }), config, { head: 'HEAD', site: 'app' }),
		).resolves.toStrictEqual(empty);
		await expect(
			readSinceLastDeploy(fakeGit([], { tags: 'deploy/app/2026-12-01-000000' }), config, {
				before: 'deploy/app/2026-12-01-000000',
				head: 'HEAD',
				site: 'app',
			}),
		).resolves.toStrictEqual(empty);
		const onMain = await readSinceLastDeploy(fakeGit([], { tags: 'deploy/app/2026-12-01-000000' }), config, {
			head: 'HEAD',
			site: 'app',
		});
		expect([onMain.onMain, onMain.deployed]).toStrictEqual([true, null]);
	});
});
