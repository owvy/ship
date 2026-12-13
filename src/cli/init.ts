import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from './context.js';

import { emptyHistory, historyPath } from '../changelog.js';
import { configFileName, defaultSkillFolders, readOrEmpty, repositoryFromRemote } from '../config.js';
import { installSkills } from './skills.js';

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
function configTemplate(repository: string): string {
	return `import { defineConfig } from '@owvy/ship';

export default defineConfig({
	ship: {
		repository: '${repository}',
		sites: {
			production: {
				name: 'example.com',
				checks: ['npm test'], // must pass before anything changes
				deploy: ['npm run deploy'], // commands that ship it, in order
				verify: [], // commands that check the live site
				announce: true,
			},
		},
		notify: {
			slack: { channel: '#release', token: 'env:SLACK_BOT_TOKEN' },
		},
		screenshots: { baseUrl: 'http://localhost:3000' },
	},
});
`;
}

/**
 * `init`: adds owvy.config.ts, the changelog folder and the agent skills
 * to a repository, leaving any that exist alone.
 */
export async function init(context: Context): Promise<void> {
	context.print('Setting up @owvy/ship:');
	const origin = await readOrEmpty(async () => context.git('remote', 'get-url', 'origin'));
	const repository = repositoryFromRemote(origin) ?? 'owner/name';
	await writeNew(context, configFileName, configTemplate(repository));
	await writeNew(context, historyPath('changelog'), emptyHistory());
	await writeNew(context, 'changelog/pending/.gitkeep', '');
	await writeNew(context, 'changelog/README.md', await readFile(path.join(context.packageRoot, 'templates/README.md')));
	// A new owvy.config.ts imports @owvy/ship, which may not be installed
	// yet, so the skills go to the default folders when it can't be loaded.
	let folders = defaultSkillFolders;
	try {
		folders = (await context.loadConfig()).skills.folders;
	} catch {
		// Not loadable yet: the default folders.
	}

	await installSkills(context, { folders, force: false, update: false });
	context.print(
		[
			'',
			`Next: name your sites and their deploy commands in ${configFileName}, then add`,
			'the changelog workflow to CI (see the @owvy/ship README).',
		].join('\n'),
	);
}
