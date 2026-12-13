import { errorText } from '../config.js';
import { checkChangelog, foldChangelog } from './changelog.js';
import { CommandError, type Context } from './context.js';
import { announce, announceFailure, pending, record } from './deploy.js';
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
  owvy-ship changelog fold [--dry-run] [<pr>...]   write merged fragments into changelog/HISTORY.md
  owvy-ship screenshot <pr> <path> [--size desktop|tablet|phone] [--host <name>] [--name <file.png>]
                                                   save a release screenshot of the local app
  owvy-ship pending [site] [--post] [--json]       what merged since the site's last deploy
  owvy-ship deploy <site> [--yes]                  run the site's deploy command, record it, post it
  owvy-ship record <site> [commit]                 tag a deploy as deploy/<site>/<time> and push it
  owvy-ship announce <site> [--yes]                post what the last deploy shipped to Slack
  owvy-ship announce-failure <site> --reason <text> [--failed-at <site>] [--commit <ref>]

Settings are read from the ship section of owvy.config.ts in the current directory.`;

type Command = (context: Context, commandArguments: readonly string[]) => Promise<void>;

const commands: Readonly<Record<string, Command>> = {
	announce,
	'announce-failure': announceFailure,
	'changelog check': checkChangelog,
	'changelog fold': async (context, commandArguments) => foldChangelog(context, commandArguments),
	deploy,
	init: async (context) => init(context),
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
