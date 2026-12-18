// `onBranch`: a deploy command run with another branch checked out at the
// commit being shipped, for a host that tells deployments apart by their Git
// branch, such as a Vercel preview deployment of `preview`. A code step:
// ship's core knows nothing of it. It moves origin's branch to the commit
// first, so nothing is checked out when that fails, then switches to the
// branch only while the command runs.

import type { StepContext, StepOption, StepValue } from '../config/environments.js';

import { createGit, type Git, gitSaysYes } from '../lib/git.js';
import { errorText } from '../lib/text.js';

/** The branch, the command and what to do when the branch went its own way. */
export interface OnBranchOptions {
	/** The branch the command runs on, such as `preview`. Origin's is created when there is none. */
	readonly branch: string;
	/** Extra environment variables for the command, as for any step. */
	readonly env?: Readonly<Record<string, StepValue>>;
	/**
	 * What to do when the branch has commits the shipped commit doesn't, such
	 * as after deploying a pull request's branch that was then squashed:
	 * `'reset'` (the default) moves it to the shipped commit anyway, since the
	 * branch only says what is deployed; `'stop'` stops the deploy, for a
	 * branch people also commit to.
	 */
	readonly ifDiverged?: 'reset' | 'stop';
	/** The shell command, run at the repository root. */
	readonly run: string;
}

/** The commit origin's `branch` is at; empty when origin has no such branch. */
async function originCommit(git: Git, branch: string): Promise<string> {
	try {
		const listed = await git('ls-remote', 'origin', `refs/heads/${branch}`);
		return listed.slice(0, listed.search(/\s|$/u));
	} catch (error) {
		throw new Error(`Couldn't ask origin where ${branch} is: ${errorText(error)}`, { cause: error });
	}
}

interface Move {
	readonly branch: string;
	readonly commit: string;
	readonly reset: boolean;
}

const howToReset = "set ifDiverged: 'reset' to move it anyway";

/**
 * Moves origin's `branch` to `commit`. Git refuses a push that would drop
 * commits; a reset forces it, but only from where origin was seen (at a
 * commit, or without the branch), so a push made meanwhile is never lost.
 */
async function moveOrigin(git: Git, { branch, commit, reset }: Move): Promise<void> {
	const lease = reset ? [`--force-with-lease=refs/heads/${branch}:${await originCommit(git, branch)}`] : [];
	try {
		await git('push', '--quiet', ...lease, 'origin', `${commit}:refs/heads/${branch}`);
	} catch (error) {
		throw new Error(
			/\((?:fetch first|non-fast-forward)\)/u.test(errorText(error))
				? `origin's ${branch} has commits that ${commit.slice(0, 7)} doesn't have. Merge them into what you ship, or ${howToReset}.`
				: `Couldn't move origin's ${branch} to ${commit.slice(0, 7)}: ${errorText(error)}`,
			{ cause: error },
		);
	}
}

/** Whether a local `branch` exists; stops when it has commits of its own that a switch would drop, unless resetting. */
async function hasLocal(git: Git, { branch, commit, reset }: Move): Promise<boolean> {
	if (!(await gitSaysYes(git, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`))) {
		return false;
	}

	if (!reset && !(await gitSaysYes(git, 'merge-base', '--is-ancestor', `refs/heads/${branch}`, commit))) {
		throw new Error(
			`Your local ${branch} has commits that ${commit.slice(0, 7)} doesn't have. Merge or drop them, or ${howToReset}.`,
		);
	}

	return true;
}

/** Runs `command` with `branch` checked out at the commit being shipped, then puts the checkout back as it was. */
async function runOnBranch(
	step: StepContext,
	command: string,
	{ branch, reset }: Omit<Move, 'commit'>,
): Promise<number> {
	const git = createGit(step.rootDirectory);
	if (!(await gitSaysYes(git, 'check-ref-format', '--branch', branch))) {
		throw new Error(`"${branch}" isn't a branch name.`);
	}

	const commit = await git('rev-parse', 'HEAD');
	const start = await git('branch', '--show-current');
	const move = { branch, commit, reset };
	const local = await hasLocal(git, move);
	await moveOrigin(git, move);
	// The same commit under another name: no file changes, so uncommitted work stays as it is.
	await git('switch', '--quiet', '--force-create', branch);
	try {
		return await step.runCommand(command, step.env);
	} finally {
		await git('switch', '--quiet', ...(start === '' ? ['--detach', commit] : [start]));
		if (!local) {
			await git('branch', '--quiet', '--delete', '--force', branch);
		}
	}
}

/**
 * A deploy step that runs a command with another branch checked out at the
 * commit being shipped, after moving origin's branch there:
 *
 *     deploy: [onBranch({ branch: 'preview', run: 'vercel deploy' })],
 */
export const onBranch = ({ branch, env = {}, ifDiverged = 'reset', run }: OnBranchOptions): StepOption => ({
	commands: [run],
	env,
	name: `${run} (on ${branch})`,
	run: async (step) => runOnBranch(step, run, { branch, reset: ifDiverged === 'reset' }),
});
