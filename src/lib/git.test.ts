import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createGit, gitSaysYes } from './git.js';

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0)) {
		rmSync(folder, { force: true, recursive: true });
	}
});

describe('git', () => {
	it('runs git in the folder and gives its trimmed output', async () => {
		const folder = mkdtempSync(path.join(tmpdir(), 'ship-git-'));
		folders.push(folder);
		const git = createGit(folder);
		await git('init', '-q', '-b', 'main');
		await expect(git('config', 'core.bare')).resolves.toBe('false');
		await expect(git('symbolic-ref', '--short', 'HEAD')).resolves.toBe('main');
	});

	it('reads a yes or no from the exit code', async () => {
		const folder = mkdtempSync(path.join(tmpdir(), 'ship-git-'));
		folders.push(folder);
		const git = createGit(folder);
		await git('init', '-q');
		await expect(gitSaysYes(git, 'rev-parse', '--git-dir')).resolves.toBe(true);
		await expect(gitSaysYes(git, 'rev-parse', '--verify', 'no-such-branch')).resolves.toBe(false);
	});
});
