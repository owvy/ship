import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { useTestRepo } from '../test/repo.js';
import { main } from './main.js';

const repo = useTestRepo();

describe('the owvy-ship command', () => {
	it('prints help', async () => {
		const run = repo.context();
		expect(await main(['--help'], run)).toBe(0);
		expect(run.output.join('')).toContain('owvy-ship changelog check');
	});

	it('refuses an unknown command', async () => {
		const run = repo.context();
		expect(await main(['ship-it'], run)).toBe(1);
		expect(run.errors.join('')).toContain('Unknown command "ship-it"');
	});

	it('sets a repository up without overwriting anything', async () => {
		rmSync(path.join(repo.root(), 'ship.config.ts'));
		const run = repo.context();
		expect([await main(['init'], run), ...run.errors]).toStrictEqual([0]);
		expect(readFileSync(path.join(repo.root(), 'ship.config.ts'), 'utf8')).toContain('defineConfig({');
		expect(readFileSync(path.join(repo.root(), 'changelog/HISTORY.md'), 'utf8')).toContain(
			'<!-- changelog:entries -->',
		);
		expect(run.output.join('\n')).toContain('"prepare": "skills sync -y"');
		expect(await main(['init'], run)).toBe(0);
		expect(run.output.filter((line) => line.startsWith('  kept'))).toHaveLength(4);
	});

	it('refuses file names and git revisions that could reach outside what they name', async () => {
		const run = repo.context();
		expect(await main(['record', 'app', '-q'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Unknown flag -q. This command takes no flags.');
		expect(await main(['record', 'app', '--', '-q'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('The commit must be a commit, branch or tag, not "-q".');
		repo.write('changelog/pending/7.md', '- Added a page.\n');
		expect(await main(['changelog', 'check', '7', '--', '--output=/tmp/owvy-ship-test'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('The base must be a commit, branch or tag, not "--output=/tmp/owvy-ship-test".');
		expect(await main(['changelog', 'check', '7', 'HEAD', '--', '-p'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('The head must be a commit, branch or tag, not "-p".');
		expect(await main(['pending', 'app', '--preveiw'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Unknown flag --preveiw. Did you mean --preview? It takes: --preview.');
	});
});
