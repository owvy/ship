import { pickEnvironment } from '../config/config.js';
import { slack } from '../plugins/slack.js';
import { useTestRepo } from '../test/repo.js';
import { releaseOf } from './report.js';

const repo = useTestRepo();

describe('releaseOf', () => {
	it('warns and reports nothing when what was shipped can not be read', async () => {
		const run = repo.context({
			config: { environments: { app: { reportTo: [slack()], url: 'https://acme.app' } } },
		});
		const config = await run.loadConfig();
		const { site } = pickEnvironment(config, ['app']);
		const commit = repo.sh('rev-parse', 'HEAD').trim();

		expect(await releaseOf(run, config, { commit, key: 'app', site })).toBeNull();
		expect(run.errors).toStrictEqual([
			'!! Nothing to report of what acme.app shipped: No deploy of acme.app is recorded yet. Run `owvy-ship record app` after deploying.',
		]);
	});
});
