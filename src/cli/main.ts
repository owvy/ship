import { errorText } from '../config.js';
import { buildChangelog, checkChangelog } from './changelog.js';
import { CommandError, type Context } from './context.js';
import { notify, pending, record } from './deploy.js';
import { envCommand } from './env.js';
import { init } from './init.js';
import { screenshot } from './screenshot.js';
import { deploy } from './ship-deploy.js';
import { skillsCommand, staleSkillsWarning } from './skills.js';

/** The CLI's help text. */
const usage = `owvy-ship: changelog fragments, release media, deploy tags and Slack release posts

Usage:
  owvy-ship init                                   add owvy.config.ts, changelog/ and the agent skills
  owvy-ship skills [--check] [--force]             install or update the agent skills (--check: fail when out of date)
  owvy-ship changelog check <pr> [base] [head]     check a pull request's fragment and media
  owvy-ship changelog build [--dry-run] [<pr>...]  write merged fragments into changelog/HISTORY.md
  owvy-ship screenshot <pr> <path-or-url> [--size desktop|tablet|phone] [--name <file.png>]
                                                   save a release screenshot of the local app
  owvy-ship pending [env] [--preview] [--json]     what merged since the environment's last deploy
  owvy-ship deploy <env> [--yes | --confirm <env>] check, deploy, record, verify and post an environment
  owvy-ship record <env> [commit]                  tag a deploy as deploy/<env>/<time> and push it
  owvy-ship notify <env> [--yes]                   post what the last deploy shipped to Slack
  owvy-ship notify <env> --failed <reason> [--failed-at <env>] [--commit <ref>]
                                                   post one line saying a deploy failed
  owvy-ship env check|sync|pull <env> [--yes]     check, sync to the host, or write .env.local from the source

Settings are read from the ship section of owvy.config.ts in the current directory.`;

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
	screenshot,
	skills: skillsCommand,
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

	let code = 0;
	try {
		await command(context, argv.slice(name.split(' ').length));
	} catch (error) {
		context.error(error instanceof CommandError ? error.message : `owvy-ship: ${errorText(error)}`);
		code = 1;
	}

	if (name !== 'init' && name !== 'skills') {
		try {
			const warning = await staleSkillsWarning(context);
			if (warning !== null) {
				context.error(warning);
			}
		} catch {
			// The command already reported what is wrong with the config.
		}
	}

	return code;
}
