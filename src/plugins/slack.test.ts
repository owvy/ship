import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';
import { onePasswordKeys } from './one-password.js';
import { slack } from './slack.js';

const repo = useTestRepo();

describe('slack', () => {
	it('takes a secret reference or a shared key from any vault as the token, and refuses others', () => {
		expect([slack().name, slack().reads]).toStrictEqual(['Slack #release', 'the Slack token from env:SLACK_BOT_TOKEN']);
		expect(slack({ channel: '#ship' }).name).toBe('Slack #ship');
		const shared = onePasswordKeys({
			items: [],
			keys: {},
			shared: { item: 'Slack release bot', keys: { SLACK_BOT_TOKEN: { copy: false } } },
			vault: 'Other',
		});
		expect(slack({ token: shared.SLACK_BOT_TOKEN }).reads).toBe(
			'the Slack token from keys.SLACK_BOT_TOKEN (op://Other/Slack release bot)',
		);

		expect(() => slack({ token: 'xoxb-secret' })).toThrow(
			'slack: token must start with op://, env:, cmd:, or be a shared key.',
		);
		const keys = onePasswordKeys({ items: ['Live'], keys: { TOKEN: {} }, vault: 'Acme' });
		expect(() => slack({ token: keys.TOKEN })).toThrow(
			'slack: token reads keys.TOKEN, which is not a shared key. One token serves every environment: list it in shared.keys.',
		);
		const twice = onePasswordKeys({
			items: [],
			keys: { TOKEN: {} },
			shared: { item: 'Slack', keys: { TOKEN: {} } },
			vault: 'Acme',
		});
		expect(() => slack({ token: twice.TOKEN })).toThrow(
			'slack: token 1Password lists TOKEN both in keys and in shared.keys. Keep each key in one of them.',
		);
	});

	it('posts one line when an environment it depends on fails, and when it is live but its checks fail', async () => {
		const texts: string[] = [];
		const slackApi: typeof fetch = async (_url, init) => {
			texts.push(init?.body instanceof URLSearchParams ? (init.body.get('text') ?? '') : '');
			return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
		};
		const config = {
			environments: {
				first: { deploy: 'fail first' },
				live: { afterDeploy: 'fail smoke', deploy: 'echo live', reportTo: [slack()] },
				second: { dependsOn: ['first'], deploy: 'echo second', reportTo: [slack()] },
			},
		};
		const run = repo.context({ config, env: { SLACK_BOT_TOKEN: 'xoxb-test' }, fetch: slackApi });
		expect(await main(['deploy', 'second', '--yes'], run)).toBe(1);
		const short = repo.sh('rev-parse', 'HEAD').slice(0, 7);
		expect(texts).toStrictEqual([
			`:warning: Deploying <https://github.com/acme/app/commit/${short}|${short}> to second failed on first, first, so second wasn't changed: \`fail first\` exited with 3.`,
		]);
		expect(await main(['deploy', 'live', '--yes'], run)).toBe(1);
		expect(texts.at(-1)).toContain('to live failed: it is live, but `fail smoke` exited with 3.');
	});
});
