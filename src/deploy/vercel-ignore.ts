import path from 'node:path';

import { readIfThere } from '../lib/files.js';
import { programsCalled } from './sign-ins.js';

const rootEntries = (ignoreFile: string): string[] =>
	ignoreFile
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.startsWith('/'))
		.map((line) => (line.endsWith('/') ? line.slice(0, -1) : line));

/** Whether `folder` is `entry` or holds it: Vercel never looks inside an ignored folder. */
const holds = (folder: string, entry: string): boolean =>
	folder !== '' && (entry === folder || entry.startsWith(`${folder}/`));

/**
 * `vercel deploy` uploads the folder as it is on disk and doesn't read
 * `.gitignore`, so a local-only folder (an e2e build, drafts) gets uploaded
 * unless `.vercelignore` keeps it out too. The root entries (`/name`) of
 * `.gitignore` that `.vercelignore` misses, itself or through a folder that
 * holds it, when a command calls `vercel`; otherwise none.
 */
export function missingVercelIgnores(
	commands: readonly string[],
	files: { readonly gitignore: string | null; readonly vercelignore: string | null },
): string[] {
	if (!programsCalled(commands).has('vercel') || files.gitignore === null) {
		return [];
	}

	const kept = rootEntries(files.vercelignore ?? '');
	return rootEntries(files.gitignore).filter((entry) => kept.every((folder) => !holds(folder, entry)));
}

/** Why `vercel deploy` would upload what git ignores, or null when `.vercelignore` covers it. */
export async function vercelIgnoreProblem(rootDirectory: string, commands: readonly string[]): Promise<string | null> {
	const missing = missingVercelIgnores(commands, {
		gitignore: await readIfThere(path.join(rootDirectory, '.gitignore')),
		vercelignore: await readIfThere(path.join(rootDirectory, '.vercelignore')),
	});
	return missing.length === 0
		? null
		: `\`vercel deploy\` uploads the folder from disk and doesn't read .gitignore. Add these, or folders that hold them, to .vercelignore: ${missing.join(', ')}`;
}
