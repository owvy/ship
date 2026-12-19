import type { Context } from '../cli/context.js';
import type { Saved } from './steps.js';

import { parseArguments, revision } from '../cli/arguments.js';
import { type Environment, pickEnvironment } from '../config/config.js';
import { prepareReporting, releaseOf } from '../release/report.js';
import { deployTagMessage, deployTagName } from './tags.js';

/**
 * Tags `sha` as deployed to the environment `key` and pushes the tag;
 * resolves to the tag. For an environment with `rollback`, the tag keeps what
 * the deploy `saved`, so a rollback can find that deploy again.
 */
export async function recordDeploy(
	context: Context,
	key: string,
	site: Environment,
	sha: string,
	saved: Saved = {},
): Promise<string> {
	const tag = deployTagName(key, context.now());
	await context.git(
		'tag',
		'--annotate',
		'--message',
		deployTagMessage(site.name, site.rollback.length === 0 ? {} : saved),
		tag,
		sha,
	);
	await context.git('push', '--quiet', 'origin', tag);
	context.print(`Recorded the deploy of ${site.name} as ${tag}.`);
	return tag;
}

/**
 * `record <env> [commit]`: tags the deployed commit as `deploy/<env>/<time>`
 * and pushes the tag, for a deploy made some other way. The environment's
 * reporters hear it went live, and what shipped.
 */
export async function record(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const commit = revision(positional[1] ?? 'HEAD', 'The commit');
	const sha = await context.git('rev-parse', `${commit}^0`);
	await recordDeploy(context, key, site, sha);
	const reporting = await prepareReporting(context, config, { commit: sha, key, site });
	await (await reporting.started()).live();
	const release = await releaseOf(context, config, { commit: sha, key, site });
	if (release !== null) {
		await reporting.shipped(release);
	}
}
