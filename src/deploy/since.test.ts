import type { Git } from '../lib/git.js';

import { parseConfig } from '../config/config.js';
import { readSinceLastDeploy, sortCommitsSinceDeploy } from './since.js';

describe('sortCommitsSinceDeploy', () => {
	it('splits pull request merges from other commits', () => {
		expect(
			sortCommitsSinceDeploy([
				{ date: '2026-11-17', sha: 'c', subject: 'Add a page (#12)' },
				{ date: '2026-11-16', sha: 'b', subject: 'Hotfix' },
			]),
		).toStrictEqual({
			otherCommits: [{ date: '2026-11-16', sha: 'b', subject: 'Hotfix' }],
			pullRequests: [{ date: '2026-11-17', number: 12, title: 'Add a page' }],
		});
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
