import { errorText } from '../config.js';
import { checkChangelog, foldChangelog } from './changelog.js';
import { CommandError, type Context } from './context.js';
import { announce, announceFailure, pending, record } from './deploy.js';
import { init } from './init.js';

/** The CLI's help text. */
const usage = `owvy-ship: changelog fragments, release media, deploy tags and Slack release posts

Usage:
  owvy-ship init                                   add owvy.config.ts, changelog/ and the Claude skill
  owvy-ship changelog check <pr> [base] [head]     check a pull request's fragment and media
  owvy-ship changelog fold [--dry-run] [<pr>...]   write merged fragments into changelog/HISTORY.md
  owvy-ship pending [site] [--post]                what merged since the site's last deploy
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
	init: async (context) => init(context),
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
