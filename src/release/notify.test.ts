import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';

const repo = useTestRepo();

describe('notify', () => {
	it('asks before announcing, and needs a recorded deploy', async () => {
		const run = repo.context();
		expect(await main(['notify', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		await main(['record', 'app'], run);
		expect(await main(['notify', 'app'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('Not posted. (Pass --yes to post without asking.)');
	});
});
