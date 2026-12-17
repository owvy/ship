import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';
import { formatPendingReport } from './pending.js';

const deployed = { date: '2026-11-15', sha: 'aaa1111', subject: 'Ship it (#10)' };

const repo = useTestRepo();

describe('pending and record', () => {
	it('records deploys and reports what merged since', async () => {
		const run = repo.context();
		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		expect(await main(['record', 'app'], run)).toBe(0);
		expect(repo.sh('ls-remote', '--tags', 'origin')).toContain('refs/tags/deploy/app/2026-12-13-102030');

		repo.write('page.txt', 'new');
		repo.write('db/migrations/0002_add.sql', 'ALTER TABLE pets ADD notes text;');
		repo.commit('Add a page (#12)');
		repo.write('changelog/media/12/release.md', '# A new page\n- Open it from the menu\n');
		repo.commit('Add release note (#13)');
		repo.sh('push', '--quiet', 'origin', 'main');
		expect(await main(['pending', 'app', '--preview'], run)).toBe(0);
		const printed = run.output.join('\n');
		expect(printed).toContain('2 pull requests merged since:');
		expect(printed).toContain('*A new page* #12');
		expect(printed).toContain('Add a page');
		expect(printed).toContain(
			'!! 1 file from warnWhenChanged changed since the last deploy:\n  db/migrations/0002_add.sql\n',
		);

		// The post links what changed since the recorded deploy.
		expect(printed).toContain('also 1 smaller fix or update (see all on GitHub)');
		expect(run.errors).toStrictEqual([]);

		repo.write('local.txt', 'not pushed');
		repo.commit('Local only');
		expect(await main(['pending', 'app', '--preview'], run)).toBe(0);
		expect(run.errors).toStrictEqual([
			"!! This checkout isn't at origin/main, so pictures and release notes are read from a different commit than the one deployed.",
		]);

		expect(await main(['pending', 'app', '--json'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Unknown flag --json.');
	});

	/** A pull request's branch with one commit, checked out. */
	const branchWithPage = () => {
		repo.sh('switch', '--quiet', '-c', 'page');
		repo.write('page.txt', 'new');
		repo.commit('wip');
	};

	/** Squashes `page` onto main and pushes it. */
	const squashPage = () => {
		repo.sh('switch', '--quiet', 'main');
		repo.sh('merge', '--quiet', '--squash', 'page');
		repo.commit('Add a page (#12)');
		repo.sh('push', '--quiet', 'origin', 'main');
	};

	it('counts from the merge of a commit deployed before it merged', async () => {
		branchWithPage();
		const run = repo.context();
		await main(['record', 'app'], run);

		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('!! That commit is not on the default branch');

		squashPage();
		const landed = repo.sh('log', '-1', '--format=%h %s');
		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain(`\nIt merged after that, with the same files, as ${landed}\n`);
		expect(run.output.at(-1)).toContain('Nothing has merged since. acme.app runs the default branch.');
		expect(run.output.at(-1)).not.toContain('!!');

		// A revert of a revert brings the deployed files back; what came between still counts.
		repo.sh('revert', '--no-edit', 'HEAD');
		repo.sh('revert', '--no-edit', 'HEAD');
		repo.sh('push', '--quiet', 'origin', 'main');
		expect(await main(['pending', 'app', '--preview'], run)).toBe(0);
		expect(run.output.at(-2)).toContain('2 commits without a pull request:');
		expect(run.errors).toStrictEqual([]);
	});

	it('counts from the merge commit of a branch deployed before it merged', async () => {
		branchWithPage();
		const run = repo.context();
		await main(['record', 'app'], run);
		repo.sh('switch', '--quiet', 'main');
		repo.sh('merge', '--quiet', '--no-ff', '-m', 'Merge the page', 'page');
		repo.sh('push', '--quiet', 'origin', 'main');

		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('Nothing has merged since. acme.app runs the default branch.');
	});

	it('counts a revert and its revert after a deploy from the default branch', async () => {
		repo.write('page.txt', 'new');
		repo.commit('Add a page (#12)');
		const run = repo.context();
		await main(['record', 'app'], run);
		repo.sh('revert', '--no-edit', 'HEAD');
		repo.sh('revert', '--no-edit', 'HEAD');
		repo.write('other.txt', 'new');
		repo.commit('Hotfix');
		repo.sh('push', '--quiet', 'origin', 'main');

		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('3 commits without a pull request:');
		expect(run.output.at(-1)).not.toContain('It merged after that');
	});

	it('still lists a pull request that merged with other files than the deployed ones', async () => {
		branchWithPage();
		const run = repo.context();
		await main(['record', 'app'], run);
		repo.write('page.txt', 'changed after the deploy');
		repo.commit('more');
		squashPage();

		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('!! That commit is not on the default branch');
		expect(run.output.at(-1)).toMatch(/1 pull request merged since:\n {2}#12 /);
	});

	it('names the pull request in the post of a deploy made before the merge', async () => {
		const run = repo.context();
		await main(['record', 'app'], run);
		branchWithPage();
		repo.write('changelog/media/12/release.md', '# A new page\n- Open it from the menu\n');
		repo.commit('note');
		await main(['record', 'app'], repo.context({ now: new Date('2026-12-14T10:00:00Z') }));
		await main(['notify', 'app'], run);
		expect(run.output.at(-2)).not.toContain('#12');

		squashPage();
		await main(['notify', 'app'], run);
		expect(run.output.at(-2)).toContain('*A new page* #12');
		// The files are the deployed ones, so the pictures are too.
		expect(run.errors).toStrictEqual([]);
	});

	it("lists a merge commit's pull request, not the commits of its branch", async () => {
		const run = repo.context();
		await main(['record', 'app'], run);
		repo.sh('switch', '--quiet', '-c', 'page');
		repo.write('page.txt', 'new');
		repo.commit('wip');
		repo.write('changelog/media/12/release.md', '# A new page\n- Open it from the menu\n');
		repo.commit('more wip');
		repo.sh('switch', '--quiet', 'main');
		repo.sh('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #12 from acme/page', '-m', 'Add a page', 'page');
		repo.sh('push', '--quiet', 'origin', 'main');

		expect(await main(['pending', 'app', '--preview'], run)).toBe(0);
		const printed = run.output.join('\n');
		expect(printed).toMatch(/\n1 pull request merged since:\n {2}#12 {2}\S+ {2}Add a page\n/);
		expect(printed).not.toContain('wip');
		expect(printed).not.toContain('without a pull request');
		expect(printed).toContain('*A new page* #12');
	});
});

describe('formatPendingReport', () => {
	it('says when no deploy is recorded', () => {
		const none = 'No deploy of acme.app is recorded yet. `owvy-ship record` records one as a git tag.';
		expect(
			formatPendingReport(
				{ commits: [], deployed: null, landed: null, onMain: true, tag: null, watchedChanges: [] },
				'acme.app',
			),
		).toBe(none);
		expect(
			formatPendingReport(
				{
					commits: [],
					deployed: null,
					landed: null,
					onMain: true,
					tag: 'deploy/app/2026-11-15-083012',
					watchedChanges: [],
				},
				'acme.app',
			),
		).toBe(none);
	});

	it('lists only the sections that have something in them', () => {
		expect(
			formatPendingReport(
				{
					commits: [
						{ date: '2026-11-17', sha: 'ccc3333', subject: 'Add a page (#12)' },
						{ date: '2026-11-16', sha: 'bbb2222', subject: 'Fix a link (#11)' },
					],
					deployed,
					landed: null,
					onMain: true,
					tag: 'deploy/app/2026-11-15-083012',
					watchedChanges: [],
				},
				'acme.app',
			),
		).toBe(
			[
				'Last deploy of acme.app: 2026-11-15 08:30 UTC (tag deploy/app/2026-11-15-083012)',
				'It shipped aaa1111 Ship it (#10)',
				'',
				'2 pull requests merged since:',
				'  #12  2026-11-17  Add a page',
				'  #11  2026-11-16  Fix a link',
			].join('\n'),
		);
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
					landed: null,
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
				'!! That commit is not on the default branch (it has not merged, merged with other changes, or the history was rewritten), so the list below counts from where the two split.',
				'',
				'1 pull request merged since:',
				'  #12  2026-11-17  Add a page',
				'',
				'1 commit without a pull request:',
				'  bbb2222  2026-11-16  Hotfix',
				'',
				'!! 2 files from warnWhenChanged changed since the last deploy:',
				'  db/migrations/0002_add.sql',
				'  vercel.json',
			].join('\n'),
		);
	});

	it('says when nothing merged since', () => {
		expect(
			formatPendingReport(
				{ commits: [], deployed, landed: null, onMain: true, tag: 'deploy/app/2026-11-15-083012', watchedChanges: [] },
				'acme.app',
			),
		).toBe(
			[
				'Last deploy of acme.app: 2026-11-15 08:30 UTC (tag deploy/app/2026-11-15-083012)',
				'It shipped aaa1111 Ship it (#10)',
				'',
				'Nothing has merged since. acme.app runs the default branch.',
			].join('\n'),
		);
	});
});
