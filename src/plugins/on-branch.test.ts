import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { parseConfig, type StepContext } from '../config/config.js';
import { useTestRepo } from '../test/repo.js';
import { onBranch, type OnBranchOptions } from './on-branch.js';

const repo = useTestRepo();

/** What one run of the step did: where its command ran, and how it ended. */
interface Ran {
	/** What the error it threw came from, when it says. */
	readonly cause?: unknown;
	readonly error: null | string;
	readonly exitCode: null | number;
	/** Each command, with the branch and commit checked out as it ran, and its env. */
	readonly seen: string[];
}

/** Runs the step as ship would, its command ending with `exitCode`. */
async function runStep(options: Partial<OnBranchOptions> = {}, exitCode = 0): Promise<Ran> {
	const step = onBranch({ branch: 'preview', run: 'vercel deploy', ...options });
	if (typeof step === 'string' || typeof step.run === 'string') {
		throw new TypeError('expected a code step');
	}

	const seen: string[] = [];
	const context: StepContext = {
		env: { TOKEN: 't' },
		print: () => {},
		rootDirectory: repo.root(),
		runCommand: async (command, env) => {
			seen.push(
				`${command} on ${repo.sh('branch', '--show-current')} at ${repo.sh('rev-parse', 'HEAD')} ${JSON.stringify(env)}`,
			);
			return exitCode;
		},
		waitFor: async (_label, work) => work(),
	};
	try {
		return { error: null, exitCode: (await step.run(context)) ?? null, seen };
	} catch (error) {
		return error instanceof Error
			? { cause: error.cause, error: error.message, exitCode: null, seen }
			: { error: String(error), exitCode: null, seen };
	}
}

const head = (): string => repo.sh('rev-parse', 'HEAD');
const branches = (): string => repo.sh('branch', '--format=%(refname:short)');
const originPreview = (): string => repo.sh('ls-remote', 'origin', 'refs/heads/preview').split(/\s/u, 1).join('');

/** A pull request's branch with one commit, checked out, as an `anyBranch` environment deploys it. */
function onFeature(): void {
	repo.sh('switch', '--quiet', '--create', 'feature');
	repo.write('feature.txt', 'x');
	repo.commit('Feature');
}

/** Makes origin refuse every push from now on, as a protected branch does. */
function refusePushes(): string {
	const hook = path.join(repo.root(), '../origin.git/hooks/pre-receive');
	writeFileSync(hook, '#!/bin/sh\necho "protected branch" >&2\nexit 1\n');
	chmodSync(hook, 0o755);
	return hook;
}

describe('onBranch', () => {
	it('is a code step that names its command, for the plan and the checks', () => {
		const { deploy = [] } =
			parseConfig(
				{ environments: { app: { deploy: onBranch({ branch: 'preview', env: { A: '1' }, run: 'vercel deploy' }) } } },
				'acme/app',
			).environments['app'] ?? {};
		expect(deploy).toMatchObject([{ commands: ['vercel deploy'], env: { A: '1' }, run: 'vercel deploy (on preview)' }]);
	});

	it('creates the branch on origin, runs the command on it at this commit, and leaves the checkout as it was', async () => {
		const first = await runStep();
		expect(first).toStrictEqual({
			error: null,
			exitCode: 0,
			seen: [`vercel deploy on preview at ${head()} {"TOKEN":"t"}`],
		});
		expect([repo.sh('branch', '--show-current'), branches(), originPreview()]).toStrictEqual(['main', 'main', head()]);

		// A later commit moves it forward; work that isn't committed stays as it is.
		repo.write('page.txt', 'new');
		repo.commit('New page');
		repo.write('page.txt', 'not committed');
		const later = await runStep({ ifDiverged: 'stop' }, 3);
		expect(later).toMatchObject({
			error: null,
			exitCode: 3,
			seen: [`vercel deploy on preview at ${head()} {"TOKEN":"t"}`],
		});
		expect([originPreview(), repo.sh('status', '--porcelain')]).toStrictEqual([head(), 'M page.txt']);

		// Nothing new: it runs all the same, without a push, which origin would now refuse.
		refusePushes();
		expect((await runStep()).seen).toHaveLength(1);
	});

	it('moves a branch that went its own way, or stops when asked to, before anything is checked out', async () => {
		onFeature();
		expect((await runStep()).error).toBeNull();
		const feature = head();
		repo.sh('switch', '--quiet', 'main');
		repo.write('main.txt', 'y');
		repo.commit('Squashed feature');

		const stopped = await runStep({ ifDiverged: 'stop' });
		expect(stopped.cause).toBeInstanceOf(Error);
		expect({ ...stopped, cause: null }).toStrictEqual({
			cause: null,
			error: `origin's preview has commits that ${head().slice(0, 7)} doesn't have. Merge them into what you ship, or set ifDiverged: 'reset' to move it anyway.`,
			exitCode: null,
			seen: [],
		});
		expect([repo.sh('branch', '--show-current'), branches(), originPreview()]).toStrictEqual([
			'main',
			'feature\nmain',
			feature,
		]);

		const reset = await runStep();
		expect(reset.seen).toStrictEqual([`vercel deploy on preview at ${head()} {"TOKEN":"t"}`]);
		expect([repo.sh('branch', '--show-current'), originPreview()]).toStrictEqual(['main', head()]);
	});

	it('keeps a local branch of that name, and stops when it has commits of its own unless resetting', async () => {
		repo.sh('branch', '--quiet', 'preview');
		expect((await runStep({ ifDiverged: 'stop' })).error).toBeNull();
		expect(branches()).toBe('main\npreview');

		repo.sh('switch', '--quiet', 'preview');
		repo.write('local.txt', 'x');
		repo.commit('Only here');
		const own = head();
		repo.sh('switch', '--quiet', 'main');
		repo.write('main.txt', 'y');
		repo.commit('On main');
		const stopped = await runStep({ ifDiverged: 'stop' });
		expect(stopped).toMatchObject({
			error: `Your local preview has commits that ${head().slice(0, 7)} doesn't have. Merge or drop them, or set ifDiverged: 'reset' to move it anyway.`,
			seen: [],
		});
		expect(repo.sh('rev-parse', 'preview')).toBe(own);

		expect((await runStep()).seen).toHaveLength(1);
		expect([repo.sh('rev-parse', 'preview'), repo.sh('branch', '--show-current')]).toStrictEqual([head(), 'main']);
	});

	it('runs where it is when that branch is checked out, and comes back to a detached checkout', async () => {
		repo.sh('switch', '--quiet', '--create', 'preview');
		const on = await runStep();
		expect(on.seen).toStrictEqual([`vercel deploy on preview at ${head()} {"TOKEN":"t"}`]);
		expect([repo.sh('branch', '--show-current'), originPreview()]).toStrictEqual(['preview', head()]);

		repo.sh('switch', '--quiet', '--detach', 'main');
		repo.sh('branch', '--quiet', '--delete', '--force', 'preview');
		const detached = await runStep({ run: 'fail deploy' }, 130);
		expect(detached).toMatchObject({ error: null, exitCode: 130 });
		expect([repo.sh('branch', '--show-current'), head(), branches()]).toStrictEqual([
			'',
			repo.sh('rev-parse', 'main'),
			expect.stringMatching(/^\(HEAD detached at [\da-f]+\)\nmain$/u),
		]);
	});

	it("says git's own reason when origin can't be asked or refuses, with nothing checked out", async () => {
		expect((await runStep({ branch: '-bad' })).error).toBe(`"-bad" isn't a branch name.`);

		const hook = refusePushes();
		const refused = await runStep();
		expect(refused.error).toMatch(
			new RegExp(
				String.raw`^Couldn't move origin's preview to ${head().slice(0, 7)}: Command failed: git push [\s\S]+remote: protected branch[\s\S]+pre-receive hook declined`,
				'u',
			),
		);

		// Someone pushes between the look and the push: a reset must not drop their commit.
		rmSync(hook);
		expect((await runStep()).error).toBeNull();
		onFeature();
		const theirs = repo.sh('commit-tree', '-m', 'Theirs', '-p', 'main', 'main^{tree}');
		const prePush = path.join(repo.root(), '.git/hooks/pre-push');
		writeFileSync(prePush, `#!/bin/sh\ngit push --quiet --no-verify --force origin ${theirs}:refs/heads/preview\n`);
		chmodSync(prePush, 0o755);
		expect(refused.cause).toBeInstanceOf(Error);
		const raced = await runStep();
		expect(raced.error).toMatch(/^Couldn't move origin's preview to [\da-f]{7}: /u);
		expect(originPreview()).toBe(theirs);
		rmSync(prePush);

		repo.sh('remote', 'set-url', 'origin', path.join(repo.root(), '../gone.git'));
		const gone = await runStep();
		expect(gone.error).toMatch(
			/^Couldn't ask origin where preview is: Command failed: git ls-remote origin refs\/heads\/preview\n/u,
		);
		expect(gone.cause).toBeInstanceOf(Error);
		expect([...refused.seen, ...raced.seen, repo.sh('branch', '--show-current'), branches()]).toStrictEqual([
			'feature',
			'feature\nmain',
		]);
	});
});
