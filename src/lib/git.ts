import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Runs git in a repository and resolves to its trimmed output. */
export type Git = (...gitArguments: string[]) => Promise<string>;

/** A `Git` for the repository at `rootDirectory`. */
export const createGit =
	(rootDirectory: string): Git =>
	async (...gitArguments) =>
		(await run('git', gitArguments, { cwd: rootDirectory, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

/** Whether a git command that answers with its exit code, such as `merge-base --is-ancestor`, says yes. */
export async function gitSaysYes(git: Git, ...gitArguments: string[]): Promise<boolean> {
	try {
		await git(...gitArguments);
		return true;
	} catch {
		return false;
	}
}
