import type { Context } from '../cli/context.js';

import { type ShippedAction, shippedActions } from '../changelog/actions.js';
import { parseArguments } from '../cli/arguments.js';
import { pickEnvironment, repositoryUrl } from '../config/config.js';
import { plural } from '../lib/text.js';
import { postsReleases } from '../release/reporter.js';
import { readShipped } from '../release/shipped.js';
import { readSinceLastDeploy, type SinceLastDeploy, sortCommitsSinceDeploy } from './since.js';
import { deployTagTime } from './tags.js';

/** The report `owvy-ship pending` (and `deploy`) prints for the environment named `siteName`. */
export function formatPendingReport(
	since: SinceLastDeploy,
	siteName: string,
	actions: readonly ShippedAction[] = [],
): string {
	const { commits, deployed, onMain, tag, watchedChanges } = since;
	if (tag === null || deployed === null) {
		return `No deploy of ${siteName} is recorded yet. \`owvy-ship record\` records one as a git tag.`;
	}

	const header = [
		`Last deploy of ${siteName}: ${deployTagTime(tag)} (tag ${tag})`,
		`It shipped ${deployed.sha} ${deployed.subject}`,
		'',
		...(onMain
			? []
			: [
					'!! That commit is no longer on the default branch (its history was rewritten), so the list below counts from where the two split.',
					'',
				]),
	];
	if (commits.length === 0) {
		return [...header, `Nothing has merged since. ${siteName} runs the default branch.`].join('\n');
	}

	const { otherCommits, pullRequests } = sortCommitsSinceDeploy(commits);
	return [
		...header,
		`${plural(pullRequests.length, 'pull request', 'pull requests')} merged since:`,
		...pullRequests.map(({ date, number, title }) => `  #${number}  ${date}  ${title}`),
		...(otherCommits.length === 0
			? []
			: [
					'',
					`${plural(otherCommits.length, 'commit', 'commits')} without a pull request:`,
					...otherCommits.map(({ date, sha, subject }) => `  ${sha}  ${date}  ${subject}`),
				]),
		...(watchedChanges.length === 0
			? []
			: [
					'',
					`!! ${plural(watchedChanges.length, 'file', 'files')} from warnWhenChanged changed since the last deploy:`,
					...watchedChanges.map((file) => `  ${file}`),
				]),
		...(actions.length === 0
			? []
			: ['', '!! Action needed:', ...actions.map(({ number, text }) => `  #${number}  ${text}`)]),
	].join('\n');
}

/** Warns when this checkout isn't at `commit`, since media and release notes are read from the checkout. */
export async function warnIfCheckoutDiffers(context: Context, commit: string): Promise<void> {
	if ((await context.git('rev-parse', 'HEAD')) !== (await context.git('rev-parse', `${commit}^0`))) {
		context.error(
			`!! This checkout isn't at ${commit}, so pictures and release notes are read from a different commit than the one deployed.`,
		);
	}
}

/**
 * `pending [env] [--preview]`: what merged since the environment's last
 * deploy, and with `--preview` what its next deploy would post, from each
 * reporter that posts releases.
 */
export async function pending(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments, { switches: ['--preview'] });
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const head = `origin/${config.defaultBranch}`;
	const since = await readSinceLastDeploy(context.git, config, { head, site: key });
	const actions = await shippedActions(context, config, since);
	context.print(formatPendingReport(since, site.name, actions));
	if (!flags.has('--preview')) {
		return;
	}

	const previews = site.reportTo.filter(postsReleases);
	if (previews.length === 0) {
		context.print(`\nNothing to preview: ${site.name} reports to nothing that posts releases, such as slack().`);
		return;
	}

	await warnIfCheckoutDiffers(context, head);
	const release = {
		actions,
		...(await readShipped(context.rootDirectory, config, since, context.error)),
		commit: await context.git('rev-parse', '--short', head),
		deployed: since.deployed?.sha ?? null,
		repositoryUrl: repositoryUrl(config),
		sha: await context.git('rev-parse', head),
		siteName: site.name,
		siteUrl: site.url,
	};
	for (const { name, preview } of previews) {
		context.print(`\nWhat the next deploy posts to ${name}:\n\n${preview(release)}`);
	}
}
