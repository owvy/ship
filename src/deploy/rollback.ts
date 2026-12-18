import type { Context } from '../cli/context.js';

import { parseArguments, revision } from '../cli/arguments.js';
import { type Environment, pickEnvironment, type ShipConfig } from '../config/config.js';
import { readForSteps } from '../keys/env.js';
import { CommandError } from '../lib/errors.js';
import { type Git, gitSaysYes } from '../lib/git.js';
import { errorText, lines, plural } from '../lib/text.js';
import { prepareReporting } from '../release/report.js';
import { checkSignIns } from './checks.js';
import { confirmDeploy, stepReaders } from './deploy.js';
import { recordDeploy } from './record.js';
import { openRevert, requireRevertable } from './revert.js';
import { type Commit, commitsIn, sortCommitsSinceDeploy } from './since.js';
import { howItEnded, readsKeys, readySteps, runSteps, type Saved } from './steps.js';
import { deployTagTime, fetchDeployTags, latestDeployTag, savedInTag } from './tags.js';

/** A recorded deploy. */
interface RecordedDeploy {
	/** Full. */
	readonly commit: string;
	readonly tag: string;
}

/** The recorded deploys of `key`, newest first. */
async function recordedDeploys(git: Git, key: string): Promise<readonly RecordedDeploy[]> {
	const tags = (await fetchDeployTags(git, key)).filter((tag) => latestDeployTag([tag], key) !== null);
	const commits = await Promise.all(tags.map(async (tag) => git('rev-parse', `${tag}^0`)));
	return tags
		.map((tag, index) => ({ commit: commits[index] ?? '', tag }))
		.toSorted((a, b) => b.tag.localeCompare(a.tag));
}

/**
 * The deploy before `live`: the newest of an older commit. Going by commits
 * and not only by time, a second rollback goes further back instead of
 * returning to what the first one took offline.
 */
async function deployBefore(
	git: Git,
	live: RecordedDeploy,
	earlier: readonly RecordedDeploy[],
): Promise<RecordedDeploy | null> {
	const [next, ...others] = earlier;
	if (next === undefined) {
		return null;
	}

	const older =
		next.commit !== live.commit && (await gitSaysYes(git, 'merge-base', '--is-ancestor', next.commit, live.commit));
	return older ? next : deployBefore(git, live, others);
}

/** The recorded deploy `wanted` names, by its tag or its commit; the newest of that commit. */
async function namedDeploy(git: Git, wanted: string, deploys: readonly RecordedDeploy[]): Promise<RecordedDeploy> {
	const byTag = deploys.find(({ tag }) => tag === wanted);
	if (byTag !== undefined) {
		return byTag;
	}

	const name = revision(wanted, 'What to roll back to');
	const commit = (await gitSaysYes(git, 'rev-parse', '--verify', '--quiet', `${name}^0`))
		? await git('rev-parse', `${name}^0`)
		: null;
	const deployed = deploys.find((each) => each.commit === commit);
	if (deployed === undefined) {
		throw new CommandError(
			`${wanted} was never deployed there. Name one of these:\n${deploys
				.slice(0, 10)
				.map(({ tag }) => `  ${tag}`)
				.join('\n')}`,
		);
	}

	return deployed;
}

/** What is live and what goes back, or an error saying why nothing can. */
async function pickDeploys(
	context: Context,
	key: string,
	site: Environment,
	wanted: string | undefined,
): Promise<{ readonly live: RecordedDeploy; readonly target: RecordedDeploy }> {
	const deploys = await recordedDeploys(context.git, key);
	const [live, ...earlier] = deploys;
	if (live === undefined) {
		throw new CommandError(`No deploy of ${site.name} is recorded, so there is nothing to go back to.`);
	}

	const target =
		wanted === undefined
			? await deployBefore(context.git, live, earlier)
			: await namedDeploy(context.git, wanted, deploys);
	if (target === null) {
		throw new CommandError(
			`No deploy of ${site.name} before ${live.tag} is recorded, so there is nothing to go back to.`,
		);
	}

	if (target.tag === live.tag) {
		throw new CommandError(`${site.name} is on ${live.tag} already.`);
	}

	return { live, target };
}

/** What `target` kept with `saveAs`; stops when a rollback command uses a name it didn't keep. */
async function savedBy(git: Git, site: Environment, target: RecordedDeploy): Promise<Saved> {
	const saved = savedInTag(await git('for-each-ref', '--format=%(contents)', `refs/tags/${target.tag}`));
	const commands = site.rollback.flatMap((step) => step.commands).join('\n');
	const missing = site.deploy
		.map(({ saveAs }) => saveAs)
		.filter((name) => name !== undefined)
		.filter((name) => !Object.hasOwn(saved, name) && new RegExp(String.raw`\b${name}\b`).test(commands));
	if (missing.length > 0) {
		throw new CommandError(
			`Nothing was changed: ${target.tag} doesn't say its ${missing.join(', ')}, which rollback needs. It was recorded without it, such as before rollback was set up. Roll back by hand, then record it: owvy-ship record <env> ${target.commit.slice(0, 7)}`,
		);
	}

	return saved;
}

const commitLines = (title: string, commits: readonly Commit[]): string[] => {
	const { otherCommits, pullRequests } = sortCommitsSinceDeploy(commits);
	return commits.length === 0
		? []
		: [
				'',
				title,
				...pullRequests.map(({ number, title: name }) => `  #${number}  ${name}`),
				...otherCommits.map(({ sha, subject }) => `  ${sha}  ${subject}`),
			];
};

/** What the rollback changes: the commits that go offline or come back, and watched files it doesn't undo. */
function formatRollback(options: {
	readonly back: readonly Commit[];
	readonly gone: readonly Commit[];
	readonly live: RecordedDeploy;
	readonly siteName: string;
	readonly target: RecordedDeploy;
	readonly watched: readonly string[];
}): string {
	const { back, gone, live, siteName, target, watched } = options;
	return [
		`${siteName} is on ${live.commit.slice(0, 7)}, deployed ${deployTagTime(live.tag)}.`,
		`It goes back to ${target.commit.slice(0, 7)}, deployed ${deployTagTime(target.tag)} (tag ${target.tag}).`,
		...commitLines('No longer live:', gone),
		...commitLines('Live again:', back),
		...(watched.length === 0
			? []
			: [
					'',
					`!! ${plural(watched.length, 'file', 'files')} from warnWhenChanged ${watched.length === 1 ? 'differs' : 'differ'}. A rollback doesn't undo what they did, such as a database migration:`,
					...watched.map((file) => `  ${file}`),
				]),
	].join('\n');
}

/** Records that `target`'s commit is live again; a tag origin refuses only warns, since it is live. */
async function recordRollback(
	context: Context,
	key: string,
	site: Environment,
	deployed: { readonly commit: string; readonly saved: Saved },
): Promise<void> {
	try {
		await recordDeploy(context, key, site, deployed.commit, deployed.saved);
	} catch (error) {
		context.error(
			`!! ${site.name} is rolled back, but that wasn't recorded: ${errorText(error).trim()}\nRecord it once origin takes the tag: owvy-ship record ${key} ${deployed.commit}`,
		);
	}
}

/** The steps of `rollback`, as `--dry-run` prints them. */
const formatPlan = (site: Environment, key: string): string =>
	[
		'',
		'Dry run: no command ran, no secret was read and nothing was changed.',
		'',
		`Roll back ${site.name}:`,
		...site.rollback.map(({ run }, index) => `  ${index + 1}. ${run}`),
		`  then tag the commit deploy/${key}/<time>`,
		...(site.afterDeploy.length === 0
			? []
			: ['', 'Then check it:', ...site.afterDeploy.map(({ run }, index) => `  ${index + 1}. ${run}`)]),
	].join('\n');

/** Stops when `site` can't be rolled back by ship. */
function requireRollback(key: string, site: Environment): void {
	if (site.disabled !== null) {
		throw new CommandError(`${site.name} is disabled (${site.disabled}), so it can't be rolled back either.`);
	}

	if (site.rollback.length === 0) {
		throw new CommandError(
			`${site.name} has no rollback commands. Set environments.${key}.rollback in ship.config.ts, such as 'vercel promote "$DEPLOYMENT_URL"'.`,
		);
	}
}

/**
 * `rollback <env> [tag | commit] [--yes | --confirm <env>] [--open-revert] [--dry-run]`:
 * puts an earlier recorded deploy of one environment back with its
 * `rollback` commands, by default the one before the live one. It says what
 * goes offline and asks, then records the commit as live again, runs
 * `afterDeploy` and tells the reporters. It only runs when someone asks for
 * it: a deploy never rolls back by itself. With `--open-revert` it also opens a
 * pull request that reverts what went offline. The default branch, the
 * environment's `dependsOn` and its database stay as they are.
 */
export async function rollback(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional, values } = parseArguments(commandArguments, {
		switches: ['--yes', '--dry-run', '--open-revert'],
		values: ['--confirm'],
	});
	const config: ShipConfig = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	requireRollback(key, site);
	const { live, target } = await pickDeploys(context, key, site, positional[1]);
	const saved = await savedBy(context.git, site, target);
	const gone = await commitsIn(context.git, `${target.commit}..${live.commit}`);
	const watched =
		config.warnWhenChanged.length === 0
			? []
			: lines(await context.git('diff', '--name-only', target.commit, live.commit, '--', ...config.warnWhenChanged));
	const back = await commitsIn(context.git, `${live.commit}..${target.commit}`);
	context.print(formatRollback({ back, gone, live, siteName: site.name, target, watched }));
	const opensRevert = flags.has('--open-revert');
	if (opensRevert) {
		await requireRevertable(context.git, config, { gone, live: live.commit });
	}

	if (flags.has('--dry-run')) {
		context.print(formatPlan(site, key));
		if (opensRevert) {
			context.print(`\nThen open a pull request that reverts what went offline on ${config.defaultBranch}.`);
		}

		return;
	}

	const steps = [...site.rollback, ...site.afterDeploy];
	await checkSignIns(
		context,
		steps.flatMap(({ commands }) => commands),
	);
	const read = stepReaders(
		context,
		steps.some((step) => readsKeys(step)) ? await readForSteps(context, config, key) : undefined,
	);
	const undo = await readySteps(site.rollback, read);
	const verify = await readySteps(site.afterDeploy, read);
	const reporting = await prepareReporting(context, config, { commit: target.commit, key, site });
	await confirmDeploy(context, {
		chain: [[key, site]],
		flags,
		key,
		summary: `Roll ${site.name} back to ${target.commit.slice(0, 7)}`,
		typed: values.get('--confirm'),
	});

	const outcome = await reporting.started();
	const kept = { ...saved, SHIP_COMMIT: target.commit };
	const { failed } = await runSteps(context, `${key} rollback`, undo, kept);
	if (failed !== null) {
		const reason = `rolling it back failed: ${howItEnded(failed)}.`;
		await outcome.failed({ failedAt: site.name, live: false, reason });
		throw new CommandError(`${howItEnded(failed)}. ${site.name} may be half rolled back; check it.`);
	}

	await recordRollback(context, key, site, { commit: target.commit, saved });
	await outcome.live();
	const { failed: check } = await runSteps(context, `${key} after rollback`, verify, kept);
	if (opensRevert) {
		await openRevert(context, config, { gone, key, live: live.commit, site, target: target.commit, watched });
	}

	if (check !== null) {
		await outcome.failed({ failedAt: site.name, live: true, reason: `${howItEnded(check)}.` });
		throw new CommandError(`!! ${site.name} is rolled back, but ${howItEnded(check)}. Check it.`);
	}

	await reporting.rolledBack({
		commit: target.commit.slice(0, 7),
		from: live.commit.slice(0, 7),
		pullRequests: sortCommitsSinceDeploy(gone).pullRequests.map(({ number, title }) => ({ number, title })),
	});
	const next =
		opensRevert || gone.length === 0
			? ''
			: ` ${config.defaultBranch} still has what went offline: revert or fix it there, or the next deploy brings it back.`;
	context.print(`\nDone: ${site.name} is back on ${target.commit.slice(0, 7)}.${next}`);
}
