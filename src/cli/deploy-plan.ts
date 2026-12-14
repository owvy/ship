import type { Environment, Step } from '../config.js';
import type { SignInCheck } from '../sign-ins.js';

import { secretPrefixes } from '../config-values.js';
import { isKeyReference } from '../env/keys.js';

/** What `deploy --dry-run` knows without running, reading or changing anything. */
export interface DeployPlan {
	/** The `beforeDeploy` commands of every environment, each once. */
	readonly beforeDeploy: readonly Step[];
	/** Whether `--skip-before-deploy` leaves them out. */
	readonly beforeDeploySkipped: boolean;
	/** The environments in order: `dependsOn` first, then the one asked for. */
	readonly chain: readonly (readonly [string, Environment])[];
	/** Other checks made before anything changes, such as an environment's keys. */
	readonly checks: readonly string[];
	/** The environment asked for. */
	readonly key: string;
	/** The Slack channel the release goes to, or null when it isn't posted. */
	readonly postsTo: string | null;
	/** Why the real deploy would stop at once, such as an unclean checkout. */
	readonly problems: readonly string[];
	readonly signIns: readonly SignInCheck[];
	/** The Slack token's reference, when the release is posted. */
	readonly slackToken: string | null;
}

const numbered = (steps: readonly Step[]): string[] =>
	steps.map((step, index) => `  ${String(index + 1)}. ${step.run}`);

/** Where a step's value comes from, when it is read rather than given: `keys.DATABASE_URL` or the reference. */
function readFrom(value: Step['env'][string]): string | null {
	if (isKeyReference(value)) {
		return `keys.${value.key}`;
	}

	return secretPrefixes.some((prefix) => value.startsWith(prefix)) ? value : null;
}

/** Each secret a step reads, by variable, with where it comes from. */
function secretsOf(steps: readonly Step[]): string[] {
	const lines: string[] = [];
	for (const step of steps) {
		for (const [name, value] of Object.entries(step.env)) {
			const from = readFrom(value);
			if (from !== null) {
				lines.push(`  read ${name} for \`${step.run}\` from ${from}`);
			}
		}
	}

	return lines;
}

/** What deploying one environment does: its keys to `syncKeysTo`, its commands, then the tag. */
function deploySection(name: string, each: Environment): string[] {
	const sync =
		each.keys === null || each.syncKeysTo === null
			? []
			: [
					{
						env: {},
						run: `write its keys from ${each.keys.source.describe(each.keys.place)} to ${each.syncKeysTo.name}`,
					},
				];
	return [
		`Deploy ${each.name}:`,
		...numbered([...sync, ...each.deploy]),
		`  then tag the commit deploy/${name}/<time>`,
	];
}

/** The steps of `deploy` in order, as `deploy --dry-run` prints them. */
export function formatDeployPlan(plan: DeployPlan): string {
	const { beforeDeploySkipped, chain, checks, key, postsTo, problems, signIns, slackToken } = plan;
	const beforeDeploy = beforeDeploySkipped ? [] : plan.beforeDeploy;
	const lines = ['Dry run: what `deploy` would do. No command ran, no secret was read and nothing was deployed.', ''];
	if (problems.length > 0) {
		lines.push('It would stop at once:', ...problems.map((problem) => `  !! ${problem}`), '');
	}

	const everyStep = [...beforeDeploy, ...chain.flatMap(([, each]) => [...each.deploy, ...each.afterDeploy])];
	const typing = chain.some(([, each]) => each.confirmByTyping);
	lines.push(
		'Before anything changes:',
		...signIns.map((check) => `  check the ${check.tool} sign-in: ${check.command}`),
		...checks.map((check) => `  ${check}`),
		...secretsOf(everyStep),
		...(slackToken === null ? [] : [`  read the Slack token from ${slackToken}`]),
		typing ? `  ask you to type ${key} (or pass --confirm ${key})` : '  ask you to confirm (or pass --yes)',
	);
	if (beforeDeploySkipped && plan.beforeDeploy.length > 0) {
		lines.push('', 'Before deploy: skipped (--skip-before-deploy):', ...numbered(plan.beforeDeploy));
	} else if (beforeDeploy.length > 0) {
		lines.push('', 'Before deploy:', ...numbered(beforeDeploy));
	}

	for (const [name, each] of chain) {
		lines.push('', ...deploySection(name, each));
	}

	for (const [, each] of chain) {
		if (each.afterDeploy.length === 0) {
			continue;
		}

		const undo = each.rollbackHint === null ? '' : ` (if one fails: ${each.rollbackHint})`;
		lines.push('', `After deploy of ${each.name}${undo}:`, ...numbered(each.afterDeploy));
	}

	lines.push('', postsTo === null ? 'No release post.' : `Then post the release to ${postsTo}.`);
	return lines.join('\n');
}
