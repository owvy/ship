import type { Environment, Step } from '../config/config.js';
import type { Chain } from './checks.js';
import type { SignInCheck } from './sign-ins.js';

import { isKeyReference } from '../keys/keys.js';
import { isSecretReference } from '../lib/secrets.js';
import { type EnvironmentStep, shownStep } from './steps.js';

/** What `deploy --dry-run` knows without running, reading or changing anything. */
export interface DeployPlan {
	/** The `beforeDeploy` commands of every environment, each once. */
	readonly beforeDeploy: readonly EnvironmentStep[];
	/** Whether `--skip-before-deploy` leaves them out. */
	readonly beforeDeploySkipped: boolean;
	/** The environments in order: `dependsOn` first, then the one asked for. */
	readonly chain: Chain;
	/** Other checks made before anything changes, such as an environment's keys. */
	readonly checks: readonly string[];
	/** The environment asked for. */
	readonly key: string;
	/** The Slack channel the release goes to, or null when it isn't posted. */
	readonly postsTo: string | null;
	/** Why the real deploy would stop at once, such as an unclean checkout. */
	readonly problems: readonly string[];
	readonly signIns: readonly SignInCheck[];
	/** Where the Slack token is read from, when the release is posted. */
	readonly slackToken: string | null;
}

const numbered = (lines: readonly string[]): string[] => lines.map((line, index) => `  ${String(index + 1)}. ${line}`);

/** A titled list of steps after a blank line; nothing without steps. */
const section = (title: string, lines: readonly string[]): string[] =>
	lines.length === 0 ? [] : ['', title, ...numbered(lines)];

const commandsOf = (steps: readonly Step[]): string[] =>
	steps.map(({ run, saveAs }) => (saveAs === undefined ? run : `${run} (keeps what it prints as ${saveAs})`));

/** The `afterDeploy` section of one environment, with its `rollbackHint` or the `rollback` ship runs. */
const afterSection = (each: Environment): string[] => {
	const undo = each.rollbackHint === null || each.rollback.length > 0 ? '' : ` (if one fails: ${each.rollbackHint})`;
	return [
		...section(`After deploy of ${each.name}${undo}:`, commandsOf(each.afterDeploy)),
		...section(`If one of those fails, roll ${each.name} back:`, commandsOf(each.rollback)),
	];
};

/** Where a step's value comes from, when it is read rather than given: a site's `keys.DATABASE_URL`, or the reference. */
function readFrom(value: Step['env'][string], site: string): string | null {
	if (isKeyReference(value)) {
		return `keys.${value.key} of ${site}`;
	}

	return isSecretReference(value) ? value : null;
}

/** Each secret a step reads, by variable, with where it comes from. */
const secretsOf = (steps: readonly EnvironmentStep[]): string[] =>
	steps.flatMap(({ site, step }) =>
		Object.entries(step.env).flatMap(([name, value]) => {
			const from = readFrom(value, site);
			return from === null ? [] : `  read ${name} for \`${step.run}\` from ${from}`;
		}),
	);

/** The step that writes an environment's keys to its `syncKeysTo`, or none. */
function syncStep({ keys, syncKeysOnDeploy, syncKeysTo }: Environment): string[] {
	if (keys === null || syncKeysTo === null || syncKeysOnDeploy === 'never') {
		return [];
	}

	const from = `write its keys from ${keys.source.describe(keys.place)} to ${syncKeysTo.name}`;
	const only =
		syncKeysOnDeploy === 'all' || keys.source.editedAt === undefined
			? ''
			: ` (only those changed since ${syncKeysTo.name} got them)`;
	return [from + only];
}

/** What deploying one environment does: its keys to `syncKeysTo`, its commands, then the tag. */
function deploySection(name: string, each: Environment): string[] {
	const sync = syncStep(each);
	return [
		`Deploy ${each.name}:`,
		...numbered([...sync, ...commandsOf(each.deploy)]),
		`  then tag the commit deploy/${name}/<time>`,
	];
}

/** The steps of `deploy` in order, as `deploy --dry-run` prints them. */
export function formatDeployPlan(plan: DeployPlan): string {
	const { beforeDeploySkipped, chain, checks, key, postsTo, problems, signIns, slackToken } = plan;
	const beforeDeploy = beforeDeploySkipped ? [] : plan.beforeDeploy;
	const everyStep = [
		...beforeDeploy,
		...chain.flatMap(([environment, each]) =>
			[...each.deploy, ...each.afterDeploy, ...each.rollback].map((step) => ({ environment, site: each.name, step })),
		),
	];
	const typing = chain.some(([, each]) => each.confirmByTyping);
	return [
		'Dry run: what `deploy` would do. No command ran, no secret was read and nothing was deployed.',
		'',
		...(problems.length === 0 ? [] : ['It would stop at once:', ...problems.map((problem) => `  !! ${problem}`), '']),
		'Before anything changes:',
		...signIns.map((check) => `  check the ${check.tool} sign-in: ${check.command}`),
		...checks.map((check) => `  ${check}`),
		...secretsOf(everyStep),
		...(slackToken === null ? [] : [`  read the Slack token from ${slackToken}`]),
		typing ? `  ask you to type ${key} (or pass --confirm ${key})` : '  ask you to confirm (or pass --yes)',
		...section(
			beforeDeploySkipped ? 'Before deploy: skipped (--skip-before-deploy):' : 'Before deploy:',
			plan.beforeDeploy.map((each) => shownStep(each)),
		),
		...chain.flatMap(([name, each]) => ['', ...deploySection(name, each)]),
		...chain.flatMap(([, each]) => afterSection(each)),
		'',
		postsTo === null ? 'No release post.' : `Then post the release to ${postsTo}.`,
	].join('\n');
}
