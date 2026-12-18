import type { Context } from '../cli/context.js';

import { parseArguments, revision } from '../cli/arguments.js';
import { type Environment, pickEnvironment } from '../config/config.js';
import { commentOnShipped, githubReporter, startDeployment } from '../release/github.js';
import { deployTagName } from './tags.js';

/** Tags `sha` as deployed to the environment `key` and pushes the tag; resolves to the tag. */
export async function recordDeploy(context: Context, key: string, site: Environment, sha: string): Promise<string> {
	const tag = deployTagName(key, context.now());
	await context.git('tag', '--annotate', '--message', `Deployed to ${site.name}`, tag, sha);
	await context.git('push', '--quiet', 'origin', tag);
	context.print(`Recorded the deploy of ${site.name} as ${tag}.`);
	return tag;
}

/** `record <env> [commit]`: tags the deployed commit as `deploy/<env>/<time>` and pushes the tag, and shows it on GitHub when the environment says so. */
export async function record(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { positional } = parseArguments(commandArguments);
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const commit = revision(positional[1] ?? 'HEAD', 'The commit');
	const sha = await context.git('rev-parse', `${commit}^0`);
	await recordDeploy(context, key, site, sha);
	const github = await githubReporter(context, config, [site]);
	const report = await startDeployment(context, config, github, { commit: sha, key, site });
	await report('success', 'Live');
	await commentOnShipped(context, config, github, { commit: sha, key, site });
}
