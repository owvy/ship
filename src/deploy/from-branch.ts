// `from-branch <branch> -- <command>`: runs a deploy command with another
// branch checked out at the same commit, for a host that tells deployments
// apart by their Git branch, such as a Vercel preview deployment of
// `preview`. It fast-forwards the branch to the commit being shipped, pushes
// it, runs the command there, and always switches back. It never rewrites
// the branch: one with commits of its own stops the deploy.

import type { Context } from '../cli/context.js';

import { CommandError } from '../lib/errors.js';
import { gitSaysYes } from '../lib/git.js';

const usage = 'Usage: owvy-ship from-branch <branch> -- <command>, such as from-branch preview -- vercel deploy';

/** How a single quote is written inside single quotes: close, an escaped quote, open again. */
const quotedQuote = String.raw`'\''`;

/** A word the shell reads back as it is: plain when safe, else in single quotes. */
export const shellWord = (word: string): string =>
	/^[\w%+,./:=@-]+$/u.test(word) ? word : `'${word.replaceAll("'", () => quotedQuote)}'`;

/** The branch and the command, from `<branch> -- <command...>`. */
function parse(commandArguments: readonly string[]): { readonly branch: string; readonly command: string } {
	const split = commandArguments.indexOf('--');
	const [branch = '', ...extra] = split === -1 ? commandArguments : commandArguments.slice(0, split);
	const command = split === -1 ? [] : commandArguments.slice(split + 1);
	if (branch === '' || extra.length > 0 || command.length === 0) {
		throw new CommandError(usage);
	}

	return { branch, command: command.map((word) => shellWord(word)).join(' ') };
}

/** Moves `branch` to `commit` without rewriting it, and pushes it. */
async function fastForward(context: Context, branch: string, commit: string): Promise<void> {
	if (!(await gitSaysYes(context.git, 'merge', '--ff-only', '--quiet', `origin/${branch}`))) {
		throw new CommandError(
			`Your local ${branch} has commits origin/${branch} doesn't have. Push or drop them by hand, then deploy again.`,
		);
	}

	// Merging an older commit changes nothing, so the branch must end exactly at `commit`.
	const moved =
		(await gitSaysYes(context.git, 'merge', '--ff-only', '--quiet', commit)) &&
		(await context.git('rev-parse', 'HEAD')) === commit;
	if (!moved) {
		throw new CommandError(
			`${branch} has commits that the commit being shipped doesn't have, and ship never rewrites a branch. Merge them into it, or reset ${branch} by hand, then deploy again.`,
		);
	}

	await context.git('push', '--quiet', 'origin', branch);
}

/** `from-branch <branch> -- <command>`: runs `command` with `branch` checked out at the current commit. */
export async function fromBranch(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { branch, command } = parse(commandArguments);
	if (!(await gitSaysYes(context.git, 'check-ref-format', '--branch', branch))) {
		throw new CommandError(`"${branch}" isn't a branch name. ${usage}`);
	}

	if ((await context.git('status', '--porcelain')) !== '') {
		throw new CommandError('Commit or stash your changes first: the command runs on what is checked out.');
	}

	const commit = await context.git('rev-parse', 'HEAD');
	const startingBranch = await context.git('branch', '--show-current');
	if (startingBranch === branch) {
		throw new CommandError(`You are on ${branch}. Check out the branch you ship, such as main, and deploy again.`);
	}

	if (!(await gitSaysYes(context.git, 'fetch', '--quiet', 'origin', branch))) {
		throw new CommandError(`origin has no branch ${branch}. Create it once with \`git push origin HEAD:${branch}\`.`);
	}

	const local = await gitSaysYes(context.git, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
	await context.git('switch', '--quiet', ...(local ? [branch] : ['--create', branch, `origin/${branch}`]));
	try {
		await fastForward(context, branch, commit);
		context.print(`\n$ ${command}   (on ${branch}, at ${commit.slice(0, 7)})`);
		const code = await context.runCommand(command);
		if (code !== 0) {
			throw new CommandError(`\`${command}\` failed on ${branch} (exit code ${code}).`);
		}
	} finally {
		await context.git('switch', '--quiet', ...(startingBranch === '' ? ['--detach', commit] : [startingBranch]));
	}
}
