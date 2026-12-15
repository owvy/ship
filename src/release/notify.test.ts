import { main } from '../cli/main.js';
import { parseConfig } from '../config/config.js';
import { groupedKeys } from '../keys/keys.js';
import { useTestRepo } from '../test/repo.js';

const repo = useTestRepo();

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
		const run = repo.context();
		expect(await main(['notify', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('No deploy of acme.app is recorded yet.');

		await main(['record', 'app'], run);
		const questions: string[] = [];
		const asked = {
			...run,
			confirm: async (question: string) => {
				questions.push(question);
				return false;
			},
		};
		expect(await main(['notify', 'app'], asked)).toBe(0);
		expect(questions).toStrictEqual(['\nPost it to #release?']);
		expect(run.output.at(-2)).toMatch(/^The post for #release:\n\n:rocket: \*acme\.app is updated\*/);
		expect(run.output.at(-1)).toBe('Not posted. (Pass --yes to post without asking.)');
	});

	it('posts what the last deploy shipped, with --yes or a yes, comparing with the deploy before', async () => {
		const { fetchFake, posts } = fakeSlack();
		const run = repo.context({ env: { SLACK_BOT_TOKEN: 'xoxb-test' }, fetch: fetchFake });
		await main(['record', 'app'], run);
		const first = repo.sh('rev-parse', '--short', 'HEAD');
		repo.write('page.txt', 'new');
		repo.commit('Add a page (#12)');
		repo.sh('push', '--quiet', 'origin', 'main');
		await main(['record', 'app'], repo.context({ now: new Date('2026-12-14T10:00:00Z') }));

		expect(await main(['notify', 'app', '--yes'], run)).toBe(0);
		expect(run.output.at(-1)).toBe('Posted to #release.');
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
		const slack = groupedKeys({
			describe: (place) => `vault/${place}`,
			keys: {},
			name: 'Vault',
			places: [],
			read: async (_context, place) => new Map(place === 'Slack bot' ? [['SLACK_BOT_TOKEN', 'xoxb-from-key']] : []),
			shared: { keys: { SLACK_BOT_TOKEN: {} }, place: 'Slack bot' },
		});
		const masked: string[] = [];
		const run = {
			...repo.context({ fetch: fetchFake }),
			loadConfig: async () =>
				parseConfig(
					{
						environments: { app: { url: 'https://acme.app', notify: true, deploy: 'echo deploy' } },
						notify: { slack: { token: slack.SLACK_BOT_TOKEN } },
					},
					'acme/app',
				),
			mask: (value: string) => {
				masked.push(value);
			},
		};
		await main(['record', 'app'], run);
		expect(await main(['notify', 'app', '--yes'], run)).toBe(0);
		expect(posts[0]?.token).toBe('Bearer xoxb-from-key');
		expect(masked).toStrictEqual(['xoxb-from-key']);

		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('  read the Slack token from keys.SLACK_BOT_TOKEN (vault/Slack bot)\n');
	});

	it('refuses an environment that does not post', async () => {
		const run = repo.context();
		expect(await main(['notify', 'bad'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe("bad doesn't post to Slack. Set notify: true for it in ship.config.ts.");
	});
});
