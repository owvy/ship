import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';
import { shellWord } from './from-branch.js';

const repo = useTestRepo();

/** A run that notes which branch is checked out when the command runs. */
function runOnBranch(code = 0) {
	const run = repo.context();
	const seen: string[] = [];
	return {
		run: {
			...run,
			runCommand: async (command: string) => {
				seen.push(`${command} on ${repo.sh('branch', '--show-current')} at ${repo.sh('rev-parse', 'HEAD')}`);
				return code;
			},
		},
		seen,
	};
}

describe('from-branch', () => {
	it('moves the branch to this commit, pushes it, runs the command there and comes back', async () => {
		repo.sh('push', '--quiet', 'origin', 'main:preview');
		repo.write('page.txt', 'new');
		repo.commit('New page');
		const head = repo.sh('rev-parse', 'HEAD');
		const { run, seen } = runOnBranch();
		expect([await main(['from-branch', 'preview', '--', 'vercel', 'deploy'], run), ...run.errors]).toStrictEqual([0]);
		expect(seen).toStrictEqual([`vercel deploy on preview at ${head}`]);
		expect(repo.sh('branch', '--show-current')).toBe('main');
		expect(repo.sh('rev-parse', 'origin/preview')).toBe(head);
		expect(run.output.join('')).toContain(`$ vercel deploy   (on preview, at ${head.slice(0, 7)})`);

		// Again, with the local branch there now and nothing new.
		const again = runOnBranch();
		expect(await main(['from-branch', 'preview', '--', 'echo', "it's", 'a b'], again.run)).toBe(0);
		expect(again.seen).toStrictEqual([String.raw`echo 'it'\''s' 'a b' on preview at ${head}`]);
	});

	it('never rewrites a branch with commits of its own, and comes back', async () => {
		repo.sh('switch', '--quiet', '--create', 'preview');
		repo.write('only-here.txt', 'x');
		repo.commit('Only on preview');
		repo.sh('push', '--quiet', 'origin', 'preview');
		repo.sh('switch', '--quiet', 'main');
		repo.sh('branch', '--quiet', '-D', 'preview');
		const { run, seen } = runOnBranch();
		expect(await main(['from-branch', 'preview', '--', 'vercel', 'deploy'], run)).toBe(1);
		expect(run.errors.join('')).toContain("preview has commits that the commit being shipped doesn't have");
		expect(seen).toStrictEqual([]);
		expect(repo.sh('branch', '--show-current')).toBe('main');
	});

	it('stops when the local branch has commits origin lacks, ahead or apart', async () => {
		repo.sh('push', '--quiet', 'origin', 'main:preview');
		repo.sh('switch', '--quiet', '--create', 'preview', 'origin/preview');
		repo.write('local.txt', 'x');
		repo.commit('Local only');
		repo.sh('switch', '--quiet', 'main');
		const ahead = runOnBranch();
		expect(await main(['from-branch', 'preview', '--', 'vercel', 'deploy'], ahead.run)).toBe(1);
		expect(ahead.run.errors.join('')).toContain("preview has commits that the commit being shipped doesn't have");

		// Someone else pushed to preview meanwhile.
		repo.sh('switch', '--quiet', '--create', 'elsewhere', 'main');
		repo.write('elsewhere.txt', 'y');
		repo.commit('Pushed from elsewhere');
		repo.sh('push', '--quiet', '--force', 'origin', 'elsewhere:preview');
		repo.sh('switch', '--quiet', 'main');
		const apart = runOnBranch();
		expect(await main(['from-branch', 'preview', '--', 'vercel', 'deploy'], apart.run)).toBe(1);
		expect(apart.run.errors.join('')).toContain("Your local preview has commits origin/preview doesn't have.");
		expect([...ahead.seen, ...apart.seen]).toStrictEqual([]);
		expect(repo.sh('branch', '--show-current')).toBe('main');
	});

	it('says what is wrong before switching anything', async () => {
		const cases: [string[], string][] = [
			[['from-branch', 'preview'], 'Usage: owvy-ship from-branch <branch> -- <command>'],
			[['from-branch', '--', 'vercel'], 'Usage: owvy-ship from-branch <branch> -- <command>'],
			[['from-branch', 'a', 'b', '--', 'vercel'], 'Usage: owvy-ship from-branch <branch> -- <command>'],
			[['from-branch', 'bad..name', '--', 'vercel'], `"bad..name" isn't a branch name.`],
			[['from-branch', 'main', '--', 'vercel'], 'You are on main.'],
			[
				['from-branch', 'preview', '--', 'vercel'],
				'origin has no branch preview. Create it once with `git push origin HEAD:preview`.',
			],
		];
		for (const [argv, message] of cases) {
			const { run, seen } = runOnBranch();
			expect(await main(argv, run)).toBe(1);
			// Each problem has its own words: a usage error doesn't also say the name is wrong.
			expect(run.errors.join('').startsWith(message)).toBe(true);
			expect(seen).toStrictEqual([]);
		}

		repo.write('dirty.txt', 'x');
		const { run } = runOnBranch();
		expect(await main(['from-branch', 'preview', '--', 'vercel'], run)).toBe(1);
		expect(run.errors.join('')).toContain('Commit or stash your changes first');
	});

	it('reports a failed command and still comes back, from a detached checkout too', async () => {
		repo.sh('push', '--quiet', 'origin', 'main:preview');
		const head = repo.sh('rev-parse', 'HEAD');
		repo.sh('switch', '--quiet', '--detach', head);
		const { run, seen } = runOnBranch(3);
		expect(await main(['from-branch', 'preview', '--', 'vercel', 'deploy'], run)).toBe(1);
		expect(seen).toHaveLength(1);
		expect(run.errors.join('')).toContain('`vercel deploy` failed on preview (exit code 3).');
		expect(repo.sh('branch', '--show-current')).toBe('');
		expect(repo.sh('rev-parse', 'HEAD')).toBe(head);
	});

	it('quotes only the words the shell would change', () => {
		expect(['vercel', '--prod', 'a=b', 'x/y.z', 'two words', "it's", '$HOME', ''].map(shellWord)).toStrictEqual([
			'vercel',
			'--prod',
			'a=b',
			'x/y.z',
			"'two words'",
			String.raw`'it'\''s'`,
			"'$HOME'",
			"''",
		]);
	});
});
