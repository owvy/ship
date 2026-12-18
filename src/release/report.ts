// Tells each environment's reporters how its deploy goes. A reporter never
// fails a deploy: what it throws is a warning naming it.

import type { Context } from '../cli/context.js';
import type { DeployFailure, Release, Reporter, ReporterContext, Rollback } from './reporter.js';

import { shippedActions } from '../changelog/actions.js';
import { type Environment, repositoryUrl, type ShipConfig } from '../config/config.js';
import { warnIfCheckoutDiffers } from '../deploy/pending.js';
import { readSinceLastDeploy } from '../deploy/since.js';
import { fetchDeployTags, latestDeployTag } from '../deploy/tags.js';
import { isKeyReference, readSharedKey } from '../keys/keys.js';
import { CommandError } from '../lib/errors.js';
import { inOrder } from '../lib/in-order.js';
import { errorText } from '../lib/text.js';
import { readShipped } from './shipped.js';

/** One environment's reporters for one deploy. Each call only warns on an error, and resolves to whether every reporter took it. */
export interface Reporting {
	readonly rolledBack: (rollback: Rollback) => Promise<boolean>;
	readonly shipped: (release: Release) => Promise<boolean>;
	readonly started: () => Promise<{
		readonly failed: (failure: DeployFailure) => Promise<boolean>;
		readonly live: () => Promise<boolean>;
	}>;
	readonly stopped: (failure: DeployFailure) => Promise<boolean>;
}

/** Calls `call` on each that has it, in order; an error is a warning naming the reporter. */
async function tell<Each>(
	context: Context,
	each: readonly { readonly name: string; readonly value: Each }[],
	call: (value: Each) => Promise<unknown> | undefined,
): Promise<boolean> {
	const results = await inOrder(each, async ({ name, value }) => {
		try {
			await call(value);
			return true;
		} catch (error) {
			context.error(`!! ${name}: ${errorText(error)}`);
			return false;
		}
	});
	return results.every(Boolean);
}

/** The context a reporter of `site` gets for a deploy of `commit`. */
function reporterContext(
	context: Context,
	config: ShipConfig,
	deploy: { readonly commit: string; readonly key: string; readonly site: Environment },
): ReporterContext {
	return {
		...context.plugins,
		commit: deploy.commit,
		environment: deploy.key,
		print: context.print,
		readToken: async (source) => {
			if (!isKeyReference(source)) {
				return context.plugins.readSecret(source);
			}

			const value = await readSharedKey(context.plugins, source);
			context.mask(value);
			return value;
		},
		repository: config.repository,
		siteName: deploy.site.name,
		siteUrl: deploy.site.url,
		waitFor: context.waitFor,
	};
}

/**
 * Prepares `reporters` (by default the environment's `reportTo`) for a deploy
 * of `commit`. One that can't be prepared warns and hears nothing.
 */
export async function prepareReporting(
	context: Context,
	config: ShipConfig,
	deploy: {
		readonly commit: string;
		readonly key: string;
		readonly reporters?: readonly Reporter[];
		readonly site: Environment;
	},
): Promise<Reporting> {
	const { reporters = deploy.site.reportTo, site } = deploy;
	const reporting = reporterContext(context, config, deploy);
	const prepared = (
		await inOrder(reporters, async (reporter) => {
			try {
				return [{ name: reporter.name, value: await reporter.prepare(reporting) }];
			} catch (error) {
				context.error(`!! ${reporter.name} hears nothing of this deploy of ${site.name}: ${errorText(error)}`);
				return [];
			}
		})
	).flat();
	return {
		rolledBack: async (rollback) => tell(context, prepared, async (report) => report.rolledBack?.(rollback)),
		// One that couldn't be prepared didn't get it either.
		shipped: async (release) =>
			(await tell(context, prepared, async (report) => report.shipped?.(release))) &&
			prepared.length === reporters.length,
		started: async () => {
			const outcomes = (
				await inOrder(prepared, async ({ name, value }) => {
					try {
						return [{ name, value: (await value.started?.()) ?? {} }];
					} catch (error) {
						context.error(`!! ${name}: ${errorText(error)}`);
						return [];
					}
				})
			).flat();
			return {
				failed: async (failure) => tell(context, outcomes, async (outcome) => outcome.failed?.(failure)),
				live: async () => tell(context, outcomes, async (outcome) => outcome.live?.()),
			};
		},
		stopped: async (failure) => tell(context, prepared, async (report) => report.stopped?.(failure)),
	};
}

/** What the last recorded deploy of `key` shipped, with media read from this checkout; an error when there is none. */
export async function lastRelease(
	context: Context,
	config: ShipConfig,
	{ key, site }: { readonly key: string; readonly site: Environment },
): Promise<Release> {
	const last = latestDeployTag(await fetchDeployTags(context.git, key), key);
	if (last === null) {
		throw new CommandError(
			`No deploy of ${site.name} is recorded yet. Run \`owvy-ship record ${key}\` after deploying.`,
		);
	}

	await warnIfCheckoutDiffers(context, last);
	const since = await readSinceLastDeploy(context.git, config, { before: last, head: last, site: key });
	return {
		actions: await shippedActions(context, config, since),
		...(await readShipped(context.rootDirectory, config, since, context.error)),
		commit: await context.git('rev-parse', '--short', `${last}^0`),
		deployed: since.deployed?.sha ?? null,
		repositoryUrl: repositoryUrl(config),
		sha: await context.git('rev-parse', `${last}^0`),
		siteName: site.name,
		siteUrl: site.url,
	};
}

/**
 * What the deploy of `commit` to `key` shipped, or null when the last
 * recorded deploy is another commit (its tag wasn't pushed), so nothing
 * is said twice or about the wrong deploy.
 */
export async function releaseOf(
	context: Context,
	config: ShipConfig,
	deploy: { readonly commit: string; readonly key: string; readonly site: Environment },
): Promise<Release | null> {
	if (deploy.site.reportTo.length === 0) {
		return null;
	}

	try {
		const release = await lastRelease(context, config, deploy);
		return release.sha === deploy.commit ? release : null;
	} catch (error) {
		context.error(`!! Nothing to report of what ${deploy.site.name} shipped: ${errorText(error)}`);
		return null;
	}
}
