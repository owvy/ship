// What people must do when a change ships, such as setting a new key: a
// changelog bullet that starts with "Action needed:". Ship lists those before
// a deploy and in the release post, so nobody has to find them in a history.

import type { Context } from '../cli/context.js';
import type { ShipConfig } from '../config/config.js';
import type { Git } from '../lib/git.js';

import { type SinceLastDeploy, sortCommitsSinceDeploy } from '../deploy/since.js';
import { fragmentPath, readActions } from './fragments.js';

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
 * The actions of the pull requests in `since`, oldest merge first. Each one's
 * fragment is read as it merged, in its squash commit, so HISTORY.md stays
 * the team's to shape and a later build or edit changes nothing here.
 */
export async function shippedActions(
	context: Context,
	config: ShipConfig,
	since: SinceLastDeploy,
): Promise<readonly ShippedAction[]> {
	const { pullRequests } = sortCommitsSinceDeploy(since.commits);
	const actions = await Promise.all(
		pullRequests.toReversed().map(async ({ number, sha }) => {
			const fragment = await fileAt(context.git, sha, fragmentPath(config.changelog.directory, number));
			return readActions(fragment.split('\n')).map((text) => ({ number, text }));
		}),
	);
	return actions.flat();
}
