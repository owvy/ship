import { main } from '../cli/main.js';
import { requestUrl, useTestRepo } from '../test/repo.js';

const repo = useTestRepo();
const env = { GITHUB_TOKEN: 'gh-token' };

/** A GitHub that takes everything, or refuses the paths `refused` matches, and keeps each request. */
function fakeGitHub(refused = /^$/) {
	const sent: { readonly body: unknown; readonly path: string; readonly token: string | null }[] = [];
	const fetchFake: typeof fetch = async (input, init) => {
		const path = requestUrl(input).replace('https://api.github.com/repos/acme/app/', '');
		const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
		sent.push({ body, path, token: new Headers(init?.headers).get('authorization') });
		return refused.test(path)
			? Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
			: Response.json({ id: 7 }, { status: 201 });
	};
	const states = () =>
		sent.flatMap(({ body, path }) =>
			typeof body === 'object' && body !== null && 'state' in body && path.endsWith('/statuses') ? [body.state] : [],
		);
	return { fetchFake, sent, states };
}

/** Replaces ship.config.ts with these environments and `github` (JavaScript source), committed and pushed. */
function useEnvironments(environments: string, github = '{ comments: true }'): void {
	repo.write('ship.config.ts', `export default { github: ${github}, environments: ${environments} };\n`);
	repo.commit('Change the environments');
	repo.sh('push', '--quiet', 'origin', 'main');
}

const reported = "url: 'https://acme.app'";
const later = new Date('2026-12-14T10:00:00Z');

describe('deploys on GitHub', () => {
	it('shows a deployment from start to live, and comments on each pull request that shipped', async () => {
		useEnvironments(`{ app: { ${reported}, deploy: 'echo deploy', afterDeploy: 'echo smoke' } }`);
		const { fetchFake, sent } = fakeGitHub();
		const inActions = { ...env, GITHUB_RUN_ID: '99' };
		const run = repo.context({ env: inActions, fetch: fetchFake });
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		const head = repo.sh('rev-parse', 'HEAD');
		const status = {
			environment_url: 'https://acme.app',
			log_url: 'https://github.com/acme/app/actions/runs/99',
		};
		// The first recorded deploy comments on nothing: what it brought live is unknown.
		expect(sent).toStrictEqual([
			{
				body: { auto_merge: false, environment: 'app', ref: head, required_contexts: [] },
				path: 'deployments',
				token: 'Bearer gh-token',
			},
			...[
				{ description: 'Deploying', state: 'in_progress' },
				{ description: 'Live', state: 'success' },
			].map((body) => ({ body: { ...body, ...status }, path: 'deployments/7/statuses', token: 'Bearer gh-token' })),
		]);

		for (const number of [12, 13]) {
			repo.write('page.txt', String(number));
			repo.commit(`Change a page (#${number})`);
		}
		repo.sh('push', '--quiet', 'origin', 'main');
		sent.length = 0;
		const second = repo.context({ env: inActions, fetch: fetchFake, now: later });
		expect(await main(['deploy', 'app', '--yes'], second)).toBe(0);
		const body = `:rocket: Live on [acme.app](https://acme.app) with ${repo.sh('rev-parse', 'HEAD')} ([log](https://github.com/acme/app/actions/runs/99)).`;
		expect(sent.slice(3)).toStrictEqual([
			{ body: { body }, path: 'issues/13/comments', token: 'Bearer gh-token' },
			{ body: { body }, path: 'issues/12/comments', token: 'Bearer gh-token' },
		]);
		expect(second.output).toContain('Commented on 2 pull requests.');
		expect(second.errors).toStrictEqual([]);
	});

	it('says which deploy failed, also when it is live but its checks fail', async () => {
		useEnvironments(
			`{ app: { ${reported}, deploy: 'fail' }, live: { ${reported}, deploy: 'echo live', afterDeploy: 'fail smoke' }, quiet: { deploy: 'echo quiet' } }`,
			"{ comments: true, environments: ['app', 'live'] }",
		);
		const failing = fakeGitHub();
		expect(await main(['deploy', 'app', '--yes'], repo.context({ env, fetch: failing.fetchFake }))).toBe(1);
		expect(failing.states()).toStrictEqual(['in_progress', 'failure']);
		expect(failing.sent.at(-1)?.body).toStrictEqual({
			description: '`fail` exited with 3.',
			environment_url: 'https://acme.app',
			state: 'failure',
		});

		const live = fakeGitHub();
		expect(await main(['deploy', 'live', '--yes'], repo.context({ env, fetch: live.fetchFake }))).toBe(1);
		expect(live.states()).toStrictEqual(['in_progress', 'success', 'failure']);
		expect(live.sent.at(-1)?.body).toMatchObject({ description: 'Live, but `fail smoke` exited with 3.' });

		const quiet = fakeGitHub();
		expect(await main(['deploy', 'quiet', '--yes'], repo.context({ env, fetch: quiet.fetchFake }))).toBe(0);
		expect(quiet.sent).toStrictEqual([]);
	});

	it('reports a deploy recorded by another pipeline', async () => {
		useEnvironments('{ app: {}, quiet: {} }', "{ comments: true, environments: ['app'] }");
		const { fetchFake, sent, states } = fakeGitHub();
		await main(['record', 'app'], repo.context({ env, fetch: fetchFake }));
		repo.write('page.txt', 'new');
		repo.commit('Add a page (#12)');
		await main(['record', 'app'], repo.context({ env, fetch: fetchFake, now: later }));
		expect(states()).toStrictEqual(['in_progress', 'success', 'in_progress', 'success']);
		expect(sent.at(-1)).toMatchObject({
			body: { body: `:rocket: Live on **app** with ${repo.sh('rev-parse', 'HEAD')}.` },
			path: 'issues/12/comments',
		});
		const count = sent.length;
		await main(['record', 'quiet'], repo.context({ env, fetch: fetchFake }));
		expect(sent).toHaveLength(count);
	});

	it('only warns when GitHub refuses, or there is no token', async () => {
		useEnvironments(`{ app: { ${reported}, deploy: 'echo deploy' } }`);
		const none = repo.context({ env: { PATH: '/nonexistent' } });
		expect(await main(['deploy', 'app', '--yes'], none)).toBe(0);
		expect(none.errors).toStrictEqual([
			'!! This deploy is not shown on GitHub: set GITHUB_TOKEN, sign in with `gh auth login`, or set github.token.',
		]);

		repo.write('page.txt', 'new');
		repo.commit('Add a page (#12)');
		repo.sh('push', '--quiet', 'origin', 'main');
		const refused = repo.context({ env, fetch: fakeGitHub(/deployments$|comments$/).fetchFake, now: later });
		expect(await main(['deploy', 'app', '--yes'], refused)).toBe(0);
		const why = 'GitHub returned 403 (Resource not accessible by integration).';
		expect(refused.errors).toStrictEqual([
			`!! GitHub doesn't show this deploy of acme.app: ${why}`,
			`!! acme.app is live, but not every pull request got its comment: ${why}`,
		]);

		const statuses = repo.context({
			env,
			fetch: fakeGitHub(/statuses$/).fetchFake,
			now: new Date('2026-12-15T10:00:00Z'),
		});
		expect(await main(['deploy', 'app', '--yes'], statuses)).toBe(0);
		expect(statuses.errors).toHaveLength(2);
	});

	it('comments on nothing when a deploy brings more pull requests than its limit, or has no tag of its own', async () => {
		useEnvironments(`{ app: { ${reported} } }`, '{ deployments: false, comments: { limit: 2 } }');
		const { fetchFake, sent } = fakeGitHub();
		const comments = () => sent.filter(({ path }) => path.endsWith('/comments'));
		await main(['record', 'app'], repo.context({ env, fetch: fetchFake }));
		const numbers = [1, 2, 3];
		for (const number of numbers) {
			repo.sh('commit', '--quiet', '--allow-empty', '-m', `Change (#${number})`);
		}
		const many = repo.context({ env, fetch: fetchFake, now: later });
		await main(['record', 'app'], many);
		expect(many.output.at(-1)).toBe('No comments on GitHub: 3 pull requests went live, more than 2.');
		expect(sent).toStrictEqual([]);

		// An older commit recorded at an older time isn't the last deploy.
		await main(
			['record', 'app', 'HEAD~1'],
			repo.context({ env, fetch: fetchFake, now: new Date('2026-12-13T12:00:00Z') }),
		);
		expect(comments()).toStrictEqual([]);
	}, 30_000);

	it('reads the token where github.token says, and only warns when it cannot', async () => {
		useEnvironments(`{ app: { ${reported}, deploy: 'echo deploy' } }`, "{ token: 'env:BOT_TOKEN' }");
		const { fetchFake, sent } = fakeGitHub();
		const run = repo.context({ env: { ...env, BOT_TOKEN: 'bot-token' }, fetch: fetchFake });
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(sent.map(({ token }) => token)).toStrictEqual(Array.from({ length: 3 }, () => 'Bearer bot-token'));

		const unread = repo.context({ env, fetch: fetchFake, now: later });
		expect(await main(['deploy', 'app', '--yes'], unread)).toBe(0);
		expect(unread.errors).toHaveLength(1);
		expect(unread.errors[0]).toMatch(/^!! This deploy is not shown on GitHub: its token can't be read: .*BOT_TOKEN/u);
		expect(sent).toHaveLength(3);
	});

	it('shows both in the plan, and tells GitHub nothing', async () => {
		useEnvironments(`{ app: { ${reported}, deploy: 'echo deploy' } }`);
		const { fetchFake, sent } = fakeGitHub();
		const run = repo.context({ env, fetch: fetchFake });
		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain(
			'  then tag the commit deploy/app/<time>\n  and show it as a deployment on GitHub\n\nThen comment on each pull request that went live on acme.app.\n\nNo release post.',
		);
		expect(sent).toStrictEqual([]);
	});
});
