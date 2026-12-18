import type { Context } from '../cli/context.js';

import { parseArguments } from '../cli/arguments.js';
import { pickEnvironment } from '../config/config.js';
import { CommandError } from '../lib/errors.js';
import { lastRelease, prepareReporting } from './report.js';
import { postsReleases } from './reporter.js';

/**
 * `notify <env> [--yes]`: sends what the environment's last recorded deploy
 * shipped again, to each of its reporters that posts releases (one with a
 * `preview`), such as after a deploy whose Slack post failed. Shows each
 * post and asks first, unless `--yes`.
 */
export async function notify(context: Context, commandArguments: readonly string[]): Promise<void> {
	const { flags, positional } = parseArguments(commandArguments, { switches: ['--yes'] });
	const config = await context.loadConfig();
	const { key, site } = pickEnvironment(config, positional);
	const reporters = site.reportTo.filter(postsReleases);
	if (reporters.length === 0) {
		throw new CommandError(
			`${site.name} has no reporter that posts releases. Add one to its reportTo in ship.config.ts, such as slack({ channel: '#release' }).`,
		);
	}

	const release = await lastRelease(context, config, { key, site });
	for (const reporter of reporters) {
		context.print(`The post for ${reporter.name}:\n\n${reporter.preview(release)}`);
	}

	const names = reporters.map(({ name }) => name).join(', ');
	if (!flags.has('--yes') && !(await context.confirm(`\nSend it to ${names}?`))) {
		context.print('Not sent. (Pass --yes to send without asking.)');
		return;
	}

	const reporting = await prepareReporting(context, config, { commit: release.sha, key, reporters, site });
	if (!(await reporting.shipped(release))) {
		throw new CommandError(`Not every post went out (above).`);
	}
}
