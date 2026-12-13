/* eslint-disable sonarjs/no-os-command-from-path -- these tests drive the git on PATH, as the CLI does */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Context } from './context.js';

import { loadConfig } from '../config.js';
import { createGit } from '../io.js';
import { main } from './main.js';

const packageRoot = path.resolve(import.meta.dirname, '../..');
const repo = { root: '' };

function sh(...gitArguments: string[]): string {
	return execFileSync('git', gitArguments, { cwd: repo.root, encoding: 'utf8' }).trim();
}

function write(relative: string, content: string): void {
	mkdirSync(path.dirname(path.join(repo.root, relative)), { recursive: true });
	writeFileSync(path.join(repo.root, relative), content);
}

function commit(subject: string): void {
	sh('add', '-A');
	sh('commit', '--quiet', '-m', subject);
}

function context(): Context & { errors: string[]; output: string[] } {
	const output: string[] = [];
	const errors: string[] = [];
	const git = createGit(repo.root);
	return {
		confirm: async () => false,
		error: (text) => {
			errors.push(text);
		},
		errors,
		git,
		loadConfig: async () => loadConfig(repo.root, async () => git('remote', 'get-url', 'origin')),
		now: () => new Date('2026-12-13T10:20:30Z'),
		output,
		packageRoot,
		print: (text) => {
			output.push(text);
		},
		rootDirectory: repo.root,
	};
}

beforeEach(() => {
	const parent = mkdtempSync(path.join(tmpdir(), 'owvy-ship-'));
	execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', path.join(parent, 'origin.git')]);
	repo.root = path.join(parent, 'app');
	execFileSync('git', ['init', '--quiet', '-b', 'main', repo.root]);
	sh('config', 'user.email', 'test@example.com');
	sh('config', 'user.name', 'Test');
	sh('remote', 'add', 'origin', path.join(parent, 'origin.git'));
	write(
		'owvy.config.ts',
		[
			'const config: { ship: Record<string, unknown> } = {',
			"\tship: { repository: 'acme/app', sites: { app: { name: 'acme.app', announce: true } } },",
			'};',
			'export default config;',
			'',
		].join('\n'),
	);
	commit('Start');
	sh('push', '--quiet', 'origin', 'main');
});

afterEach(() => {
	rmSync(path.dirname(repo.root), { force: true, recursive: true });
});

describe('owvy-ship', () => {
	it('prints help', async () => {
		const run = context();
		expect(await main(['--help'], run)).toBe(0);
		expect(run.output.join('')).toContain('owvy-ship changelog check');
	});

	it('refuses an unknown command', async () => {
		const run = context();
		expect(await main(['ship-it'], run)).toBe(1);
		expect(run.errors.join('')).toContain('Unknown command "ship-it"');
	});

	it('sets a repository up without overwriting anything', async () => {
		rmSync(path.join(repo.root, 'owvy.config.ts'));
		const run = context();
		expect(await main(['init'], run)).toBe(0);
		expect(readFileSync(path.join(repo.root, 'owvy.config.ts'), 'utf8')).toContain('defineConfig({');
		expect(readFileSync(path.join(repo.root, 'changelog/HISTORY.md'), 'utf8')).toContain('<!-- changelog:entries -->');
		expect(existsSync(path.join(repo.root, '.claude/skills/release-notes/SKILL.md'))).toBe(true);
		expect(await main(['init'], run)).toBe(0);
		expect(run.output.at(-6)).toContain('kept');
	});

	it("checks a pull request's fragment, other fragments and media", async () => {
		const run = context();
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Missing changelog/pending/7.md');

		write('changelog/pending/7.md', '- Added a page.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('changelog/pending/7.md is valid.');

		write('changelog/pending/6.md', '- Not mine.\n');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('- changelog/pending/6.md');

		rmSync(path.join(repo.root, 'changelog/pending/6.md'));
		write('changelog/media/7/notes.txt', 'x');
		expect(await main(['changelog', 'check', '7'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain("changelog/media/7/ can't be posted:");
	});

	it('records deploys and reports what merged since', async () => {
		const run = context();
		expect(await main(['pending'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		expect(await main(['record', 'app'], run)).toBe(0);
		expect(sh('ls-remote', '--tags', 'origin')).toContain('refs/tags/deploy/app/2026-12-13-102030');

		write('page.txt', 'new');
		commit('Add a page (#12)');
		write('changelog/media/12/release.md', '# A new page\n- Open it from the menu\n');
		commit('Add release note (#13)');
		sh('push', '--quiet', 'origin', 'main');
		expect(await main(['pending', 'app', '--post'], run)).toBe(0);
		const printed = run.output.join('\n');
		expect(printed).toContain('2 pull requests merged since:');
		expect(printed).toContain('*A new page* #12');
		expect(printed).toContain('Add a page');
	});

	it('asks before announcing, and needs a recorded deploy', async () => {
		const run = context();
		expect(await main(['announce', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		await main(['record', 'app'], run);
		expect(await main(['announce', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('Not posted. (Pass --yes to post without asking.)');
	});
});
