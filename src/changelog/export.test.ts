import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';
import { emptyHistory, updateHistory } from './fragments.js';

const repo = useTestRepo();

describe('changelog export', () => {
	it('prints the history as JSON and nothing else, with the actions apart', async () => {
		const url = 'https://github.com/acme/app/pull/12';
		repo.write(
			'changelog/HISTORY.md',
			updateHistory(emptyHistory(), {
				fragment: '- Sent from our domain.\n- Action needed: set EMAIL_FROM\n',
				mergedAt: '2026-12-13T11:00:00Z',
				pullUrl: url,
				title: 'Send emails',
			}).history,
		);
		const run = repo.context();
		expect(await main(['changelog', 'export'], run)).toBe(0);
		expect(run.output).toHaveLength(1);
		expect(JSON.parse(run.output[0] ?? '')).toStrictEqual([
			{
				actions: ['set EMAIL_FROM'],
				changes: ['Sent from our domain.'],
				date: '2026-12-13',
				number: 12,
				title: 'Send emails',
				url,
			},
		]);
	});

	it('is an empty list before anything merged, and says when there is no history', async () => {
		const run = repo.context();
		expect(await main(['changelog', 'export'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('No changelog/HISTORY.md. `owvy-ship init` adds one.');
		repo.write('changelog/HISTORY.md', emptyHistory());
		expect(await main(['changelog', 'export'], run)).toBe(0);
		expect(run.output).toStrictEqual(['[]']);
		expect(await main(['changelog', 'export', 'file.json'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Usage: owvy-ship changelog export > <file>.json');
	});
});
