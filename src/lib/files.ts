import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

/**
 * The real path of `relative` under `rootDirectory`. Refused when a
 * symbolic link takes it outside the repository: a pull request could
 * commit `changelog/media/12/shot.png` as a link to `~/.ssh/id_ed25519`,
 * and the deploy would post that file to Slack.
 */
export async function repositoryFile(rootDirectory: string, relative: string): Promise<string> {
	const root = await realpath(rootDirectory);
	const file = await realpath(path.join(rootDirectory, relative));
	if (!file.startsWith(`${root}${path.sep}`)) {
		throw new Error(`${relative} is a link to something outside the repository; commit the file itself.`);
	}

	return file;
}

/** A file's text, or null when there is none. */
export const readIfThere = async (file: string): Promise<string | null> =>
	existsSync(file) ? readFile(file, 'utf8') : null;
