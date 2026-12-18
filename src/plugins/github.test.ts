import type { EnvironmentOptions } from '../config/config.js';

import { main } from '../cli/main.js';
import { requestUrl, useTestRepo } from '../test/repo.js';
import { type CommentOptions, githubDeployments, pullRequestComments } from './github.js';
import { onePasswordKeys } from './one-password.js';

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

/** Both GitHub reporters, with the same options. */
const github = (options: CommentOptions = {}) => [githubDeployments(options), pullRequestComments(options)];

/** A config of these environments, each reported to `reportTo` unless it says otherwise. */
const withEnvironments = (environments: Readonly<Record<string, EnvironmentOptions>>) => ({ environments });

const app = { deploy: 'echo deploy', reportTo: github(), url: 'https://acme.app' };
const later = new Date('2026-12-14T10:00:00Z');

/** Commits one change per pull request number, pushed. */
function merge(numbers: readonly number[]): void {
	for (const number of numbers) {
		repo.write('page.txt', String(number));
		repo.commit(`Change a page (#${number})`);
	}
	repo.sh('push', '--quiet', 'origin', 'main');
}

describe('deploys on GitHub', () => {
	it('shows a deployment from start to live, and comments on each pull request that shipped', async () => {
		const config = withEnvironments({ app: { ...app, afterDeploy: 'echo smoke' } });
		const { fetchFake, sent } = fakeGitHub();
		const inActions = { ...env, GITHUB_RUN_ID: '99' };
		const run = repo.context({ config, env: inActions, fetch: fetchFake });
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
			].map((each) => ({ body: { ...each, ...status }, path: 'deployments/7/statuses', token: 'Bearer gh-token' })),
		]);

		merge([12, 13]);
		const second = repo.context({ config, env: inActions, fetch: fetchFake, now: later });
		expect(await main(['deploy', 'app', '--yes'], second)).toBe(0);
		const body = `:rocket: Live on [acme.app](https://acme.app) with ${repo.sh('rev-parse', '--short', 'HEAD')} ([log](https://github.com/acme/app/actions/runs/99)).`;
		expect(sent.slice(6)).toStrictEqual([
			{ body: { body }, path: 'issues/13/comments', token: 'Bearer gh-token' },
			{ body: { body }, path: 'issues/12/comments', token: 'Bearer gh-token' },
		]);
		expect(second.output).toContain('Commented on 2 pull requests.');
		expect(second.errors).toStrictEqual([]);
	});

	it('says which deploy failed, also when it is live but its checks fail', async () => {
		const config = withEnvironments({
			app: { ...app, deploy: 'fail' },
			live: { afterDeploy: 'fail smoke', deploy: 'echo live', reportTo: github(), url: 'https://acme.app' },
			next: { dependsOn: ['app'], deploy: 'echo next', reportTo: github() },
			quiet: { deploy: 'echo quiet' },
		});
		const failing = fakeGitHub();
		expect(await main(['deploy', 'app', '--yes'], repo.context({ config, env, fetch: failing.fetchFake }))).toBe(1);
		expect(failing.states()).toStrictEqual(['in_progress', 'failure']);
		expect(failing.sent.at(-1)?.body).toStrictEqual({
			description: '`fail` exited with 3.',
			environment_url: 'https://acme.app',
			state: 'failure',
		});

		// next never started: only app's deployment exists.
		const stopped = fakeGitHub();
		expect(await main(['deploy', 'next', '--yes'], repo.context({ config, env, fetch: stopped.fetchFake }))).toBe(1);
		expect(stopped.sent.filter(({ path }) => path === 'deployments')).toHaveLength(1);

		const live = fakeGitHub();
		expect(await main(['deploy', 'live', '--yes'], repo.context({ config, env, fetch: live.fetchFake }))).toBe(1);
		expect(live.states()).toStrictEqual(['in_progress', 'success', 'failure']);
		expect(live.sent.at(-1)?.body).toMatchObject({ description: 'Live, but `fail smoke` exited with 3.' });

		const quiet = fakeGitHub();
		expect(await main(['deploy', 'quiet', '--yes'], repo.context({ config, env, fetch: quiet.fetchFake }))).toBe(0);
		expect(quiet.sent).toStrictEqual([]);
	});

	it('reports a deploy recorded by another pipeline', async () => {
		const config = withEnvironments({ app: { reportTo: github() }, quiet: {} });
		const { fetchFake, sent, states } = fakeGitHub();
		await main(['record', 'app'], repo.context({ config, env, fetch: fetchFake }));
		merge([12]);
		await main(['record', 'app'], repo.context({ config, env, fetch: fetchFake, now: later }));
		expect(states()).toStrictEqual(['in_progress', 'success', 'in_progress', 'success']);
		expect(sent.at(-1)).toStrictEqual({
			body: { body: `:rocket: Live on **app** with ${repo.sh('rev-parse', '--short', 'HEAD')}.` },
			path: 'issues/12/comments',
			token: 'Bearer gh-token',
		});
		// Without a url, nor a run in Actions, a status links nothing.
		expect(sent.find(({ path }) => path.endsWith('/statuses'))?.body).toStrictEqual({
			description: 'Deploying',
			state: 'in_progress',
		});
		const count = sent.length;
		await main(['record', 'quiet'], repo.context({ config, env, fetch: fetchFake }));
		expect(sent).toHaveLength(count);
	});

	it('only warns when GitHub refuses, or there is no token', async () => {
		const config = withEnvironments({ app });
		const none = repo.context({ config, env: { PATH: '/nonexistent' } });
		expect(await main(['deploy', 'app', '--yes'], none)).toBe(0);
		const noToken = 'no GitHub token: set GITHUB_TOKEN, sign in with `gh auth login`, or pass token.';
		expect(none.errors).toStrictEqual([
			`!! GitHub deployments hears nothing of this deploy of acme.app: ${noToken}`,
			`!! pull request comments hears nothing of this deploy of acme.app: ${noToken}`,
		]);

		merge([12]);
		const refused = repo.context({ config, env, fetch: fakeGitHub(/deployments$|comments$/).fetchFake, now: later });
		expect(await main(['deploy', 'app', '--yes'], refused)).toBe(0);
		const why = 'GitHub returned 403 (Resource not accessible by integration).';
		expect(refused.errors).toStrictEqual([`!! GitHub deployments: ${why}`, `!! pull request comments: ${why}`]);

		const statuses = repo.context({
			config,
			env,
			fetch: fakeGitHub(/statuses$/).fetchFake,
			now: new Date('2026-12-15T10:00:00Z'),
		});
		expect(await main(['deploy', 'app', '--yes'], statuses)).toBe(0);
		// The deployment is made, but GitHub refuses its "in progress", so it hears nothing more.
		expect(statuses.errors).toStrictEqual([`!! GitHub deployments: ${why}`]);
	});

	it('warns when GitHub gives no deployment id, and cuts a long reason to what GitHub takes', async () => {
		const noId: typeof fetch = async () => Response.json({}, { status: 201 });
		const config = withEnvironments({
			app,
			long: { deploy: `fail ${'x'.repeat(200)}`, reportTo: [githubDeployments()] },
		});
		const run = repo.context({ config, env, fetch: noId });
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(run.errors).toStrictEqual(["!! GitHub deployments: GitHub's answer has no deployment id."]);

		const { fetchFake, sent } = fakeGitHub();
		expect(await main(['deploy', 'long', '--yes'], repo.context({ config, env, fetch: fetchFake, now: later }))).toBe(
			1,
		);
		const description = sent.at(-1)?.body;
		expect(description).toMatchObject({ state: 'failure' });
		expect(JSON.stringify(description)).toContain(`"description":"\`fail ${'x'.repeat(134)}"`);
	});

	it('comments on nothing when a deploy brings more pull requests than its limit, or has no tag of its own', async () => {
		const config = withEnvironments({ app: { reportTo: [pullRequestComments({ limit: 2 })] } });
		const { fetchFake, sent } = fakeGitHub();
		// The first recorded deploy comments on none, even with pull requests in the history.
		merge([7]);
		const first = repo.context({ config, env, fetch: fetchFake });
		await main(['record', 'app'], first);
		expect([sent, first.output.filter((line) => line.startsWith('Commented'))]).toStrictEqual([[], []]);
		for (const number of [1, 2, 3]) {
			repo.sh('commit', '--quiet', '--allow-empty', '-m', `Change (#${number})`);
		}
		const many = repo.context({ config, env, fetch: fetchFake, now: later });
		await main(['record', 'app'], many);
		expect(many.output.at(-1)).toBe('No comments on GitHub: 3 pull requests went live, more than 2.');

		// An older commit recorded at an older time isn't the last deploy.
		const older = repo.context({ config, env, fetch: fetchFake, now: new Date('2026-12-13T12:00:00Z') });
		await main(['record', 'app', 'HEAD~1'], older);
		expect([sent, older.errors]).toStrictEqual([[], []]);

		// As many as the limit is fine.
		merge([8, 9]);
		const two = repo.context({ config, env, fetch: fetchFake, now: new Date('2026-12-16T10:00:00Z') });
		await main(['record', 'app'], two);
		expect(two.output.at(-1)).toBe('Commented on 2 pull requests.');
	});

	it('reads the token where its token option says, and only warns when it cannot', async () => {
		const config = withEnvironments({ app: { ...app, reportTo: github({ token: 'env:BOT_TOKEN' }) } });
		const { fetchFake, sent } = fakeGitHub();
		const run = repo.context({ config, env: { ...env, BOT_TOKEN: 'bot-token' }, fetch: fetchFake });
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(sent.map(({ token }) => token)).toStrictEqual(Array.from({ length: 3 }, () => 'Bearer bot-token'));

		const unread = repo.context({ config, env, fetch: fetchFake, now: later });
		expect(await main(['deploy', 'app', '--yes'], unread)).toBe(0);
		expect(unread.errors).toHaveLength(2);
		expect(unread.errors[0]).toMatch(/^!! GitHub deployments hears nothing of this deploy of acme\.app: .*BOT_TOKEN/u);
		expect(sent).toHaveLength(3);
	});

	it('shows both in the plan, and tells GitHub nothing', async () => {
		const { fetchFake, sent } = fakeGitHub();
		const run = repo.context({ config: withEnvironments({ app }), env, fetch: fetchFake });
		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('  read the GitHub token from GITHUB_TOKEN, else the gh sign-in\n');
		expect(run.output.at(-1)).toMatch(/\n\nReported to GitHub deployments, pull request comments for acme\.app\.$/u);
		expect(sent).toStrictEqual([]);
	});

	it('refuses options it cannot use when the config loads', () => {
		expect([pullRequestComments({ limit: 1 }).name, githubDeployments().name]).toStrictEqual([
			'pull request comments',
			'GitHub deployments',
		]);
		expect(pullRequestComments().reads).toBe('the GitHub token from GITHUB_TOKEN, else the gh sign-in');
		expect(() => pullRequestComments({ limit: 0 })).toThrow(
			'pullRequestComments: limit must be a whole number of at least 1.',
		);
		expect(() => githubDeployments({ token: 'ghp_secret' })).toThrow(
			'githubDeployments: token must start with op://, env:, cmd:, or be a shared key.',
		);
		expect(() => pullRequestComments({ token: 'ghp_secret' })).toThrow('pullRequestComments: token must start');
		const keys = onePasswordKeys({
			items: ['Live'],
			keys: { TOKEN: {} },
			shared: { item: 'Bots', keys: { GITHUB_TOKEN: {} } },
			vault: 'Acme',
		});
		expect(() => githubDeployments({ token: keys.TOKEN })).toThrow(
			'githubDeployments: token reads keys.TOKEN, which is not a shared key.',
		);
		expect(githubDeployments({ token: keys.GITHUB_TOKEN }).reads).toBe(
			'the GitHub token from keys.GITHUB_TOKEN (op://Acme/Bots)',
		);
	});
});
