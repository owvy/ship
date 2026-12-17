import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { useTestRepo } from '../test/repo.js';
import { main } from './main.js';

const repo = useTestRepo();

describe('the owvy-ship command', () => {
	it('prints help', async () => {
		for (const argv of [[], ['--help'], ['-h'], ['help']]) {
			const run = repo.context();
			expect(await main(argv, run)).toBe(0);
			expect(run.output.join('')).toContain('owvy-ship changelog check');
		}
	});

	it('prints the installed version', async () => {
		const { version } = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../package.json'), 'utf8')) as {
			version: string;
		};
		for (const argv of [['--version'], ['-v'], ['version']]) {
			const run = repo.context();
			expect([await main(argv, run), run.output.join('').trim(), ...run.errors]).toStrictEqual([0, version]);
		}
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
		expect(readFileSync(path.join(repo.root(), 'changelog/pending/.gitkeep'), 'utf8')).toBe('');
		expect(readFileSync(path.join(repo.root(), 'changelog/README.md'), 'utf8')).toBe(
			readFileSync(path.join(import.meta.dirname, '../../templates/README.md'), 'utf8'),
		);
		const next = [
			'',
			'Next:',
			'  1. Name your environments and their deploy commands in ship.config.ts.',
			'  2. Add the changelog workflow to CI (see the @owvy/ship README).',
			'  3. Install the agent skills: `npm install -D skills`, then add',
			'     "prepare": "skills sync -y" to the scripts in package.json.',
		].join('\n');
		expect(run.output).toStrictEqual([
			'Setting up @owvy/ship:',
			'  created  ship.config.ts',
			'  created  changelog/HISTORY.md',
			'  created  changelog/pending/.gitkeep',
			'  created  changelog/README.md',
			next,
		]);
		run.output.length = 0;
		expect(await main(['init'], run)).toBe(0);
		expect(run.output.slice(1, 5)).toStrictEqual([
			'  kept     ship.config.ts',
			'  kept     changelog/HISTORY.md',
			'  kept     changelog/pending/.gitkeep',
			'  kept     changelog/README.md',
		]);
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
