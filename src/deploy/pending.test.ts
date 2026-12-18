import { main } from '../cli/main.js';
import { githubDeployments } from '../plugins/github.js';
import { slack } from '../plugins/slack.js';
import { useTestRepo } from '../test/repo.js';
import { formatPendingReport } from './pending.js';

const deployed = { date: '2026-11-15', sha: 'aaa1111', subject: 'Ship it (#10)' };

const repo = useTestRepo();

describe('pending and record', () => {
	it('records deploys and reports what merged since', async () => {
		const run = repo.context({
			config: {
				environments: { app: { reportTo: [githubDeployments(), slack()], url: 'https://acme.app' } },
				warnWhenChanged: ['db/migrations/**'],
			},
		});
		expect(await main(['pending', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		// Recorded without reporters: this test is about pending, not the post.
		expect(await main(['record', 'app'], repo.context())).toBe(0);
		expect(repo.sh('ls-remote', '--tags', 'origin')).toContain('refs/tags/deploy/app/2026-12-13-102030');

		repo.write('page.txt', 'new');
		repo.write('db/migrations/0002_add.sql', 'ALTER TABLE pets ADD notes text;');
		repo.commit('Add a page (#12)');
		repo.write('changelog/media/12/release.md', '# A new page\n- Open it from the menu\n');
		repo.commit('Add release note (#13)');
		repo.sh('push', '--quiet', 'origin', 'main');
		expect(await main(['pending', 'app', '--preview'], run)).toBe(0);
		const printed = run.output.join('\n');
		// Only reporters that post releases have a preview.
		expect(run.output.filter((line) => line.startsWith('\nWhat the next deploy posts to'))).toStrictEqual([
			expect.stringMatching(/^\nWhat the next deploy posts to Slack #release:\n\n:rocket: /u),
		]);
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

		const quiet = repo.context();
		expect(await main(['pending', 'app', '--preview'], quiet)).toBe(0);
		expect(quiet.output.at(-1)).toBe(
			'\nNothing to preview: acme.app reports to nothing that posts releases, such as slack().',
		);

		expect(await main(['pending', 'app', '--json'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Unknown flag --json.');
	});

	it('lists the actions needed, read from each fragment as it merged, oldest merge first', async () => {
		const run = repo.context();
		await main(['record', 'app'], run);
		repo.write('changelog/pending/12.md', '- Emails.\n- Action needed: set EMAIL_FROM\n');
		repo.commit('Send emails (#12)');
		repo.write('changelog/pending/13.md', '- **Action needed:** tell <support>\n');
		repo.commit('Change a price (#13)');
		// changelog build moves the fragments out, and HISTORY.md may look like anything.
		repo.sh('rm', '--quiet', 'changelog/pending/12.md', 'changelog/pending/13.md');
		repo.write('changelog/HISTORY.md', '# Our own format\n\n- Action needed: not read from here\n');
		repo.commit('Build changelog');
		repo.sh('push', '--quiet', 'origin', 'main');
		// Read from git, not from the files on disk.
		repo.write('changelog/pending/13.md', '- Action needed: something else\n');

		const preview = repo.context({
			config: { environments: { app: { reportTo: [slack()], url: 'https://acme.app' } } },
		});
		expect(await main(['pending', 'app', '--preview'], preview)).toBe(0);
		expect(preview.output.at(-2)).toMatch(
			/\n\n!! Action needed:\n {2}#12 {2}set EMAIL_FROM\n {2}#13 {2}tell <support>$/,
		);
		expect(preview.output.at(-1)).toContain(
			'see all on GitHub)\n:warning: *Action needed* (#12): set EMAIL_FROM\n:warning: *Action needed* (#13): tell &lt;support&gt;',
		);
		repo.sh('clean', '--quiet', '--force', '-d');
		const later = repo.context({ now: new Date('2026-12-14T10:00:00Z') });
		expect(await main(['deploy', 'app', '--yes'], later)).toBe(0);
		expect(later.output.join('\n').split('!! Action needed:')).toHaveLength(2);
		// What the deploy shipped carries them too, for the reporters.
		const declined = { ...preview, confirm: async () => false };
		expect(await main(['notify', 'app'], declined)).toBe(0);
		expect(preview.output.at(-2)).toContain(':warning: *Action needed* (#12): set EMAIL_FROM');
	});

	it('stops when a fragment is there but cannot be read, instead of hiding its actions', async () => {
		const run = repo.context();
		await main(['record', 'app'], run);
		repo.write('changelog/pending/12.md', '- Action needed: set EMAIL_FROM\n');
		repo.commit('Send emails (#12)');
		repo.sh('push', '--quiet', 'origin', 'main');
		const unreadable = {
			...run,
			git: async (...gitArguments: string[]) =>
				gitArguments[0] === 'cat-file'
					? Promise.reject(new Error('could not fetch the blob'))
					: run.git(...gitArguments),
		};

		expect(await main(['pending', 'app'], unreadable)).toBe(1);
		expect(run.errors.at(-1)).toContain('could not fetch the blob');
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

		const preview = repo.context({
			config: { environments: { app: { reportTo: [slack()], url: 'https://acme.app' } } },
		});
		expect(await main(['pending', 'app', '--preview'], preview)).toBe(0);
		const printed = preview.output.join('\n');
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
			formatPendingReport({ commits: [], deployed: null, onMain: true, tag: null, watchedChanges: [] }, 'acme.app'),
		).toBe(none);
		expect(
			formatPendingReport(
				{ commits: [], deployed: null, onMain: true, tag: 'deploy/app/2026-11-15-083012', watchedChanges: [] },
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
				'!! 2 files from warnWhenChanged changed since the last deploy:',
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
