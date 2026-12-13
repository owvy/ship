import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from './context.js';

import { emptyHistory, historyPath } from '../changelog.js';
import { configFileName, readOrEmpty, repositoryFromRemote } from '../config.js';

/** Where `init` puts the Claude skill, relative to the repository. */
const skillPath = '.claude/skills/release-notes/SKILL.md';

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
			production: { name: 'example.com', announce: true },
		},
		slack: { channel: '#release', token: 'env:SLACK_BOT_TOKEN' },
	},
});
`;
}

/**
 * `init`: adds owvy.config.ts, the changelog folder and the Claude skill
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
	const skill = path.join(context.rootDirectory, skillPath);
	if (existsSync(skill)) {
		context.print(`  kept     ${skillPath}`);
	} else {
		await mkdir(path.dirname(skill), { recursive: true });
		await copyFile(path.join(context.packageRoot, 'skill/SKILL.md'), skill);
		context.print(`  created  ${skillPath}`);
	}

	context.print(
		[
			'',
			`Next: name your sites in ${configFileName}, then add the changelog workflow and a`,
			'`changelog check` step to CI (see the @owvy/ship README).',
		].join('\n'),
	);
}
