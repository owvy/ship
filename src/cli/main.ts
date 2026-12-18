import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from './context.js';

import { buildChangelog } from '../changelog/build.js';
import { checkChangelog } from '../changelog/check.js';
import { deploy } from '../deploy/deploy.js';
import { pending } from '../deploy/pending.js';
import { record } from '../deploy/record.js';
import { rollback } from '../deploy/rollback.js';
import { envCommand } from '../keys/env.js';
import { CommandError } from '../lib/errors.js';
import { errorText } from '../lib/text.js';
import { notify } from '../release/notify.js';
import { init } from './init.js';
import { pickCommand } from './menu.js';

/** The CLI's help text. */
const usage = `owvy-ship: release notes, deploys, keys and release posts

Usage:
  owvy-ship init                                   add ship.config.ts and changelog/
  owvy-ship changelog check <pr> [base] [head]     check a pull request's fragment and media
  owvy-ship changelog build [--dry-run] [<pr>...]  write merged fragments into changelog/HISTORY.md
  owvy-ship pending [env] [--preview]              what merged since the environment's last deploy
  owvy-ship deploy <env> [--yes | --confirm <env>] check, deploy, record, verify and report an environment
  owvy-ship deploy <env> --dry-run                 print what deploy would do, and do none of it
  owvy-ship deploy <env> --skip-before-deploy      for an emergency fix: deploy without beforeDeploy
  owvy-ship rollback <env> [tag | commit]          put an earlier deploy back: the one before, or the one named
  owvy-ship rollback <env> --open-revert           also open a pull request that reverts what went offline
  owvy-ship rollback <env> --dry-run               print what rollback would do, and do none of it
  owvy-ship record <env> [commit]                  tag a deploy as deploy/<env>/<time>, push it and report it
  owvy-ship notify <env> [--yes]                   post what the last deploy shipped again (slack())
  owvy-ship env check|sync|pull <env> [--yes]     check, sync to the host, or write .env.local from the source
  owvy-ship --version                              the installed version

Run it without a command in a terminal to pick one from a menu.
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
	rollback,
};

/** The installed version, from the package's own package.json. */
async function installedVersion(context: Context): Promise<string> {
	const manifest: unknown = JSON.parse(await readFile(path.join(context.packageRoot, 'package.json'), 'utf8'));
	const version: unknown =
		typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, 'version') : undefined;
	if (typeof version !== 'string') {
		throw new CommandError(`No version in ${path.join(context.packageRoot, 'package.json')}.`);
	}

	return version;
}

/** Prints why a command failed: its own words for a `CommandError`, else the error's text. */
function report(context: Context, error: unknown): number {
	context.error(error instanceof CommandError ? error.message : `owvy-ship: ${errorText(error)}`);
	return 1;
}

/**
 * Without a command in a terminal: what the menu picks, run as if typed
 * (and shown, so it can be typed next time). Elsewhere, the help text.
 */
async function runFromMenu(context: Context): Promise<number> {
	try {
		const picked = await pickCommand(context);
		if (picked === null) {
			context.print(usage);
			return 0;
		}

		context.print(`\n$ owvy-ship ${picked.join(' ')}`);
		return await main(picked, context);
	} catch (error) {
		return report(context, error);
	}
}

/** Runs the CLI with `argv` (without `node` and the script) and resolves to its exit code. */
export async function main(argv: readonly string[], context: Context): Promise<number> {
	const [first = '', second = ''] = argv;
	if (first === '') {
		return runFromMenu(context);
	}

	if (['--help', '-h', 'help'].includes(first)) {
		context.print(usage);
		return 0;
	}

	if (['--version', '-v', 'version'].includes(first)) {
		try {
			context.print(await installedVersion(context));
			return 0;
		} catch (error) {
			return report(context, error);
		}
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
		return report(context, error);
	}
}
