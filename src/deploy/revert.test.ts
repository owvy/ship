import { main } from '../cli/main.js';
import { requestUrl, useTestRepo } from '../test/repo.js';

const repo = useTestRepo();

const config = { environments: { app: { deploy: 'echo deploy', rollback: 'undo' } }, warnWhenChanged: ['db/**'] };

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 13, 10, minute));

/** Commits and pushes `files` as `subject`. */
function merge(subject: string, files: Readonly<Record<string, string>>): void {
	for (const [file, content] of Object.entries(files)) {
		repo.write(file, content);
	}
	repo.commit(subject);
	repo.sh('push', '--quiet', 'origin', 'main');
}

const deploy = async (minute: number): Promise<number> =>
	main(['deploy', 'app', '--yes'], repo.context({ config, now: at(minute) }));

/** Rolls back with `--open-revert`; `status` is what GitHub answers. */
async function rollBack(minute: number, status = 201) {
	const asked: { readonly body: Record<string, string>; readonly url: string }[] = [];
	const github: typeof fetch = async (input, init) => {
		asked.push({
			body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, string>,
			url: requestUrl(input),
		});
		return Response.json({ html_url: 'https://github.com/acme/app/pull/9', message: 'Not allowed' }, { status });
	};
	const run = repo.context({ config, env: { GITHUB_TOKEN: 'token' }, fetch: github, now: at(minute) });
	const exitCode = await main(['rollback', 'app', '--open-revert', '--yes'], run);
	return { asked, errors: run.errors.join('\n'), exitCode, output: run.output.join('\n') };
}

const branch = 'revert/app-2026-12-13-10-05-00';
const onBranch = (file: string): string => {
	repo.sh('fetch', '--quiet', 'origin', branch);
	return repo.sh('show', `FETCH_HEAD:${file}`);
};

describe('rollback --open-revert', () => {
	it('opens a pull request that reverts what went offline, and keeps later work and the changelog', async () => {
		merge('One (#1)', { 'app.txt': 'one\n' });
		await deploy(1);
		merge('feat: two (#2)', { 'app.txt': 'two\n', 'changelog/pending/2.md': '- Two.\n', 'db/two.sql': 'two\n' });
		merge('Pushed', { 'other.txt': 'other\n' });
		await deploy(2);
		merge('Three (#3)', { 'later.txt': 'later\n' });
		const head = repo.sh('rev-parse', 'HEAD');

		const { asked, errors, exitCode, output } = await rollBack(5);
		expect([exitCode, errors]).toStrictEqual([0, '']);
		expect(output).toContain('Opened https://github.com/acme/app/pull/9 to revert it on main.');
		expect(output).not.toContain('still has what went offline');
		expect(asked).toHaveLength(1);
		expect(asked[0]?.url).toBe('https://api.github.com/repos/acme/app/pulls');
		expect(asked[0]?.body).toMatchObject({
			base: 'main',
			head: branch,
			title: 'revert: 2 changes rolled back from app',
		});
		const body = asked[0]?.body['body'];
		expect(body).toContain('- feat: two (#2)\n- Pushed (');
		expect(body).toContain('- `db/two.sql`');

		expect(onBranch('app.txt')).toBe('one');
		expect(onBranch('later.txt')).toBe('later');
		expect(onBranch('changelog/pending/2.md')).toBe('- Two.');
		expect(repo.sh('diff', '--name-only', 'origin/main', 'FETCH_HEAD').split('\n')).toStrictEqual([
			'app.txt',
			'db/two.sql',
			'other.txt',
		]);
		expect(repo.sh('rev-parse', 'FETCH_HEAD^')).toBe(head);
		// The checkout and the default branch stay as they were, and no worktree is left.
		expect(repo.sh('rev-parse', 'HEAD', 'origin/main')).toBe(`${head}\n${head}`);
		expect(repo.sh('status', '--porcelain')).toBe('');
		expect(repo.sh('worktree', 'list').split('\n')).toHaveLength(1);
	});

	it('names the one change it reverts, and gives the link when GitHub refuses the pull request', async () => {
		merge('One (#1)', { 'app.txt': 'one\n' });
		await deploy(1);
		merge('feat: two (#2)', { 'app.txt': 'two\n' });
		await deploy(2);
		const { asked, errors, exitCode } = await rollBack(5, 403);
		expect(exitCode).toBe(0);
		expect(asked[0]?.body['title']).toBe('revert: feat: two (#2)');
		expect(errors).toContain("pull request wasn't opened: GitHub returned 403 (Not allowed).");
		expect(errors).toContain(`https://github.com/acme/app/compare/main...${branch}?expand=1`);
		expect(onBranch('app.txt')).toBe('one');
	});

	it('only warns when later commits changed the same lines, or the change is gone already', async () => {
		merge('One (#1)', { 'app.txt': 'one\n' });
		await deploy(1);
		merge('Two (#2)', { 'app.txt': 'two\n' });
		await deploy(2);
		merge('Three (#3)', { 'app.txt': 'three\n' });
		const conflict = await rollBack(5);
		expect([conflict.exitCode, conflict.asked]).toStrictEqual([0, []]);
		expect(conflict.errors).toContain('No revert was opened: later commits changed the same lines in app.txt.');
		expect(repo.sh('worktree', 'list').split('\n')).toHaveLength(1);

		await main(['rollback', 'app', 'HEAD^', '--yes'], repo.context({ config, now: at(6) }));
		merge('Back to one (#4)', { 'app.txt': 'one\n' });
		const reverted = await rollBack(7);
		expect([reverted.exitCode, reverted.asked, reverted.errors]).toStrictEqual([0, [], '']);
		expect(reverted.output).toContain("main doesn't have what went offline any more");
	});

	it('stops before rolling back when there is nothing on the default branch to revert', async () => {
		merge('One (#1)', { 'app.txt': 'one\n' });
		await deploy(1);
		repo.sh('checkout', '--quiet', '-b', 'side');
		repo.write('app.txt', 'side\n');
		repo.commit('Side');
		await main(['record', 'app'], repo.context({ config, now: at(2) }));
		repo.commands.length = 0;
		expect((await rollBack(5)).errors).toContain("What is live isn't on main");
		expect(repo.commands).toStrictEqual([]);

		await main(['rollback', 'app', '--yes'], repo.context({ config, now: at(6) }));
		const forward = repo.context({ config });
		expect(await main(['rollback', 'app', 'side', '--open-revert', '--yes'], forward)).toBe(1);
		expect(forward.errors.join('')).toContain('Nothing goes offline, so there is nothing to revert.');
	});

	it('pushes nothing when the revert cannot be committed', async () => {
		merge('One (#1)', { 'app.txt': 'one\n' });
		await deploy(1);
		merge('Two (#2)', { 'app.txt': 'two\n' });
		await deploy(2);
		merge('Three (#3)', { 'later.txt': 'later\n' });
		repo.sh('config', 'commit.gpgsign', 'true');
		repo.sh('config', 'gpg.format', 'openpgp');
		repo.sh('config', 'gpg.program', 'false');
		const { asked, errors, exitCode } = await rollBack(5);
		expect([exitCode, asked]).toStrictEqual([0, []]);
		expect(errors).toContain('No revert was opened: git could not commit the revert');
	});

	it('says in a dry run that it would open one', async () => {
		merge('One (#1)', { 'app.txt': 'one\n' });
		await deploy(1);
		merge('Two (#2)', { 'app.txt': 'two\n' });
		await deploy(2);
		const run = repo.context({ config });
		expect(await main(['rollback', 'app', '--open-revert', '--dry-run'], run)).toBe(0);
		expect(run.output.join('\n')).toContain('Then open a pull request that reverts what went offline on main.');
	});
});
