import type { Context } from './context.js';

import { buildChangelog } from '../changelog/build.js';
import { checkChangelog } from '../changelog/check.js';
import { deploy } from '../deploy/deploy.js';
import { pending } from '../deploy/pending.js';
import { record } from '../deploy/record.js';
import { envCommand } from '../keys/env.js';
import { CommandError } from '../lib/errors.js';
import { errorText } from '../lib/text.js';
import { notify } from '../release/notify.js';
import { init } from './init.js';

/** The CLI's help text. */
const usage = `owvy-ship: release notes, deploys, keys and Slack release posts

Usage:
  owvy-ship init                                   add ship.config.ts and changelog/
  owvy-ship changelog check <pr> [base] [head]     check a pull request's fragment and media
  owvy-ship changelog build [--dry-run] [<pr>...]  write merged fragments into changelog/HISTORY.md
  owvy-ship pending [env] [--preview]              what merged since the environment's last deploy
  owvy-ship deploy <env> [--yes | --confirm <env>] check, deploy, record, verify and post an environment
  owvy-ship deploy <env> --dry-run                 print what deploy would do, and do none of it
  owvy-ship deploy <env> --skip-before-deploy      for an emergency fix: deploy without beforeDeploy
  owvy-ship record <env> [commit]                  tag a deploy as deploy/<env>/<time> and push it
  owvy-ship notify <env> [--yes]                   post what the last deploy shipped to Slack
  owvy-ship env check|sync|pull <env> [--yes]     check, sync to the host, or write .env.local from the source

Settings are read from ship.config.ts in the current directory.`;

type Command = (context: Context, commandArguments: readonly string[]) => Promise<void>;

const commands: Readonly<Record<string, Command>> = {
	'changelog build': async (context, commandArguments) => buildChangelog(context, commandArguments),
	'changelog check': checkChangelog,
	deploy,
	env: envCommand,
	init: async (context) => init(context),
	notify,
	pending,
	record,
};

/** Runs the CLI with `argv` (without `node` and the script) and resolves to its exit code. */
export async function main(argv: readonly string[], context: Context): Promise<number> {
	const [first = '', second = ''] = argv;
	if (['', '--help', '-h', 'help'].includes(first)) {
		context.print(usage);
		return 0;
	}

	const pair = `${first} ${second}`;
	const name = Object.hasOwn(commands, pair) ? pair : first;
	const command = commands[name];
	if (command === undefined) {
		context.error(`Unknown command "${first}".\n\n${usage}`);
		return 1;
	}

	try {
		await command(context, argv.slice(name.split(' ').length));
		return 0;
	} catch (error) {
		context.error(error instanceof CommandError ? error.message : `owvy-ship: ${errorText(error)}`);
		return 1;
	}
}
