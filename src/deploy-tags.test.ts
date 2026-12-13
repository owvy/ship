import {
	deployTagName,
	deployTagTime,
	formatPendingReport,
	latestDeployTag,
	sortCommitsSinceDeploy,
} from './deploy-tags.js';

const deployed = { date: '2026-11-15', sha: 'aaa1111', subject: 'Ship it (#10)' };

describe('deploy tags', () => {
	it('names and reads a tag in UTC', () => {
		const tag = deployTagName('app', new Date('2026-11-15T08:30:12.345Z'));
		expect(tag).toBe('deploy/app/2026-11-15-083012');
		expect(deployTagTime(tag)).toBe('2026-11-15 08:30 UTC');
	});

	it("picks the newest of a site's tags and ignores others", () => {
		expect(
			latestDeployTag(
				[
					'deploy/app/2026-11-15-083012',
					'deploy/app/2026-11-16-000000',
					'deploy/demo/2026-12-01-000000',
					'deploy/app/later',
				],
				'app',
			),
		).toBe('deploy/app/2026-11-16-000000');
		expect(latestDeployTag([], 'app')).toBeNull();
	});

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

describe('formatPendingReport', () => {
	it('says when no deploy is recorded', () => {
		expect(
			formatPendingReport({ commits: [], deployed: null, onMain: true, tag: null, watchedChanges: [] }, 'acme.app'),
		).toMatch(/No deploy of acme\.app is recorded yet/);
	});

	it('lists pull requests, other commits and watched files that changed', () => {
		expect(
			formatPendingReport(
				{
					commits: [
						{ date: '2026-11-17', sha: 'ccc3333', subject: 'Add a page (#12)' },
						{ date: '2026-11-16', sha: 'bbb2222', subject: 'Hotfix' },
					],
					deployed,
					onMain: false,
					tag: 'deploy/app/2026-11-15-083012',
					watchedChanges: ['db/migrations/0002_add.sql', 'vercel.json'],
				},
				'acme.app',
			),
		).toBe(
			[
				'Last deploy of acme.app: 2026-11-15 08:30 UTC (tag deploy/app/2026-11-15-083012)',
				'It shipped aaa1111 Ship it (#10)',
				'',
				'!! That commit is no longer on the default branch (its history was rewritten), so the list below counts from where the two split.',
				'',
				'1 pull request merged since:',
				'  #12  2026-11-17  Add a page',
				'',
				'1 commit without a pull request:',
				'  bbb2222  2026-11-16  Hotfix',
				'',
				'!! 2 files from ship.warnWhenChanged changed since the last deploy:',
				'  db/migrations/0002_add.sql',
				'  vercel.json',
			].join('\n'),
		);
	});

	it('says when nothing merged since', () => {
		expect(
			formatPendingReport(
				{ commits: [], deployed, onMain: true, tag: 'deploy/app/2026-11-15-083012', watchedChanges: [] },
				'acme.app',
			),
		).toMatch(/Nothing has merged since\. acme\.app runs the default branch\.$/);
	});
});
