// What people must do when a change ships, such as setting a new key: a
// changelog bullet that starts with "Action needed:". Ship lists those before
// a deploy and in the release post, so nobody has to find them in a history.

import type { Context } from '../cli/context.js';
import type { ShipConfig } from '../config/config.js';
import type { Git } from '../lib/git.js';

import { type SinceLastDeploy, sortCommitsSinceDeploy } from '../deploy/since.js';
import { fragmentPath, historyPath, readActions } from './fragments.js';
import { readHistory } from './history.js';

/** Something to do for a change that ships, and the pull request that asks for it. */
export interface ShippedAction {
	readonly number: number;
	readonly text: string;
}

/** A file as it is at `commit`, or empty when there is none. */
async function fileAt(git: Git, commit: string, file: string): Promise<string> {
	try {
		return await git('show', `${commit}:${file}`);
	} catch {
		return '';
	}
}

/**
 * The actions of the pull requests in `since`, oldest merge first, read at
 * `head`: from each one's fragment, or from HISTORY.md once it was built in.
 */
export async function shippedActions(
	context: Context,
	config: ShipConfig,
	since: SinceLastDeploy,
	head: string,
): Promise<readonly ShippedAction[]> {
	const { pullRequests } = sortCommitsSinceDeploy(since.commits);
	if (pullRequests.length === 0) {
		return [];
	}

	const { directory } = config.changelog;
	const history = readHistory(await fileAt(context.git, head, historyPath(directory)));
	const actions = await Promise.all(
		pullRequests.toReversed().map(async ({ number }) => {
			const fragment = await fileAt(context.git, head, fragmentPath(directory, number));
			const recorded = history.find((entry) => entry.number === number)?.bullets ?? [];
			return readActions([...fragment.split('\n'), ...recorded]).map((text) => ({ number, text }));
		}),
	);
	return actions.flat();
}
