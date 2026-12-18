import { main } from '../cli/main.js';
import { groupedKeys } from '../keys/keys.js';
import { githubDeployments } from '../plugins/github.js';
import { slack } from '../plugins/slack.js';
import { useTestRepo } from '../test/repo.js';

const repo = useTestRepo();

/** acme.app, posting to Slack; `record` reports to it too, so tests record without it. */
const posting = { environments: { app: { reportTo: [slack()], url: 'https://acme.app' } } };

/** A Slack that accepts every post and keeps each text and token. */
function fakeSlack() {
	const posts: { readonly text: string; readonly token: string | null }[] = [];
	const fetchFake: typeof fetch = async (_url, init) => {
		posts.push({
			text: init?.body instanceof URLSearchParams ? (init.body.get('text') ?? '') : '',
			token: new Headers(init?.headers).get('authorization'),
		});
		return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
	};
	return { fetchFake, posts };
}

describe('notify', () => {
	it('asks before posting, and needs a recorded deploy', async () => {
		const run = repo.context({ config: posting });
		expect(await main(['notify', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		await main(['record', 'app'], repo.context());
		const questions: string[] = [];
		const asked = {
			...run,
			confirm: async (question: string) => {
				questions.push(question);
				return false;
			},
		};
		expect(await main(['notify', 'app'], asked)).toBe(0);
		expect(questions).toStrictEqual(['\nSend it to Slack #release?']);
		expect(run.output.at(-2)).toMatch(/^The post for Slack #release:\n\n:rocket: \*acme\.app is updated\*/);
		expect(run.output.at(-1)).toBe('Not sent. (Pass --yes to send without asking.)');
	});

	it('posts what the last deploy shipped, with --yes or a yes, comparing with the deploy before', async () => {
		const { fetchFake, posts } = fakeSlack();
		const run = repo.context({ config: posting, env: { SLACK_BOT_TOKEN: 'xoxb-test' }, fetch: fetchFake });
		await main(['record', 'app'], repo.context());
		const first = repo.sh('rev-parse', '--short', 'HEAD');
		repo.write('page.txt', 'new');
		repo.commit('Add a page (#12)');
		repo.sh('push', '--quiet', 'origin', 'main');
		await main(['record', 'app'], repo.context({ now: new Date('2026-12-14T10:00:00Z') }));

		expect(await main(['notify', 'app', '--yes'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('Posted the release to #release.');
		expect(run.waits).toStrictEqual(['Posting to #release']);
		expect(posts).toHaveLength(1);
		expect(posts[0]?.token).toBe('Bearer xoxb-test');
		expect(posts[0]?.text).toContain(`/compare/${first}...`);
		expect(posts[0]?.text).toContain('1 smaller fix');

		const agreeing = { ...run, confirm: async () => true };
		expect(await main(['notify', 'app'], agreeing)).toBe(0);
		expect(posts).toHaveLength(2);
	});

	it('reads the token from a shared key, and hides it in Actions logs', async () => {
		const { fetchFake, posts } = fakeSlack();
		const vault = groupedKeys({
			describe: (place) => `vault/${place}`,
			keys: {},
			name: 'Vault',
			places: [],
			read: async (_context, place) => new Map(place === 'Slack bot' ? [['SLACK_BOT_TOKEN', 'xoxb-from-key']] : []),
			shared: { keys: { SLACK_BOT_TOKEN: {} }, place: 'Slack bot' },
		});
		const masked: string[] = [];
		const config = {
			environments: {
				app: { deploy: 'echo deploy', reportTo: [slack({ token: vault.SLACK_BOT_TOKEN })], url: 'https://acme.app' },
			},
		};
		const run = {
			...repo.context({ config, fetch: fetchFake }),
			mask: (value: string) => {
				masked.push(value);
			},
		};
		await main(['record', 'app'], repo.context());
		expect(await main(['notify', 'app', '--yes'], run)).toBe(0);
		expect(posts[0]?.token).toBe('Bearer xoxb-from-key');
		expect(masked).toStrictEqual(['xoxb-from-key']);

		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('  read the Slack token from keys.SLACK_BOT_TOKEN (vault/Slack bot)\n');
	});

	it('refuses an environment that does not post releases, and fails when a post fails', async () => {
		const run = repo.context({ config: { environments: { app: { reportTo: [githubDeployments()] } } } });
		expect(await main(['notify', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			"app has no reporter that posts releases. Add one to its reportTo in ship.config.ts, such as slack({ channel: '#release' }).",
		);

		await main(['record', 'app'], repo.context());
		const unread = repo.context({ config: posting });
		expect(await main(['notify', 'app', '--yes'], unread)).toBe(1);
		expect(unread.errors).toStrictEqual([
			'!! Slack #release hears nothing of this deploy of acme.app: SLACK_BOT_TOKEN is not set.',
			'Not every post went out (above).',
		]);
	});
});
