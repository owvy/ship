import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Context } from './context.js';

/** Where agent skills go: Claude's folder always, the shared `.agents` one when the repo has it. */
const skillFolders = ['.claude/skills', '.agents/skills'];

/**
 * Copies the package's skills (`skills/<name>/SKILL.md`) into the repo.
 * With `overwrite` false a skill already there is kept; with true it is
 * brought up to date with this version of the package.
 */
export async function installSkills(context: Context, options: { readonly overwrite: boolean }): Promise<void> {
	const source = path.join(context.packageRoot, 'skills');
	const names = (await readdir(source, { withFileTypes: true }))
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.toSorted((a, b) => a.localeCompare(b));
	const folders = skillFolders.filter(
		(folder, index) => index === 0 || existsSync(path.join(context.rootDirectory, folder)),
	);
	for (const folder of folders) {
		for (const name of names) {
			const content = await readFile(path.join(source, name, 'SKILL.md'), 'utf8');
			const relative = `${folder}/${name}/SKILL.md`;
			const target = path.join(context.rootDirectory, relative);
			const current = existsSync(target) ? await readFile(target, 'utf8') : null;
			if (current === content || (current !== null && !options.overwrite)) {
				context.print(`  kept     ${relative}`);
				continue;
			}

			await mkdir(path.dirname(target), { recursive: true });
			await writeFile(target, content);
			context.print(`  ${current === null ? 'created ' : 'updated '} ${relative}`);
		}
	}
}
