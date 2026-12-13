import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from './context.js';

import { emptyHistory, historyPath } from '../changelog.js';
import { configFileName } from '../config.js';

async function writeNew(context: Context, relative: string, content: Buffer | string): Promise<void> {
	const target = path.join(context.rootDirectory, relative);
	if (existsSync(target)) {
		context.print(`  kept     ${relative}`);
		return;
	}

	await mkdir(path.dirname(target), { recursive: true });
	await writeFile(target, content);
	context.print(`  created  ${relative}`);
}

/** A starting `owvy.config.ts`. */
const configTemplate = `import { defineConfig } from '@owvy/ship';

export default defineConfig({
	ship: {
		environments: {
			production: {
				url: 'https://example.com',
				beforeDeploy: ['npm test'],
				deploy: ['npm run deploy'],
				afterDeploy: [],
				notify: true,
			},
		},
		notify: {
			slack: { channel: '#release', token: 'env:SLACK_BOT_TOKEN' },
		},
		screenshots: { baseUrl: 'http://localhost:3000' },
	},
});
`;

/**
 * `init`: adds owvy.config.ts and the changelog folder to a repository,
 * leaving any file that exists alone.
 */
export async function init(context: Context): Promise<void> {
	context.print('Setting up @owvy/ship:');
	await writeNew(context, configFileName, configTemplate);
	await writeNew(context, historyPath('changelog'), emptyHistory());
	await writeNew(context, 'changelog/pending/.gitkeep', '');
	await writeNew(context, 'changelog/README.md', await readFile(path.join(context.packageRoot, 'templates/README.md')));
	context.print(
		[
			'',
			'Next:',
			`  1. Name your environments and their deploy commands in ${configFileName}.`,
			'  2. Add the changelog workflow to CI (see the @owvy/ship README).',
			'  3. Install the agent skills: `npm install -D skills`, then add',
			'     "prepare": "skills sync -y" to the scripts in package.json.',
		].join('\n'),
	);
}
