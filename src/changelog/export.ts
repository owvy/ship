import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from '../cli/context.js';

import { parseArguments } from '../cli/arguments.js';
import { CommandError } from '../lib/errors.js';
import { historyPath, isAction, readActions } from './fragments.js';
import { readHistory } from './history.js';

/**
 * `changelog export`: prints HISTORY.md as JSON, newest first, for an app
 * that shows its own "What's new" page. Nothing else goes to the output, so
 * it can be written straight to a file.
 */
export async function exportChangelog(context: Context, commandArguments: readonly string[]): Promise<void> {
	if (parseArguments(commandArguments).positional.length > 0) {
		throw new CommandError('Usage: owvy-ship changelog export > <file>.json');
	}

	const { directory } = (await context.loadConfig()).changelog;
	const file = path.join(context.rootDirectory, historyPath(directory));
	if (!existsSync(file)) {
		throw new CommandError(`No ${historyPath(directory)}. \`owvy-ship init\` adds one.`);
	}

	const entries = readHistory(await readFile(file, 'utf8')).map(({ bullets, date, number, title, url }) => ({
		actions: readActions(bullets),
		changes: bullets.filter((bullet) => !isAction(bullet)).map((bullet) => bullet.slice(2).trim()),
		date,
		number,
		title,
		url,
	}));
	context.print(JSON.stringify(entries, null, 2));
}
