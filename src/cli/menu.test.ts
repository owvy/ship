import type { EnvTarget } from '../keys/plugin.js';
import type { Choice, Context } from './context.js';

import { parseConfig } from '../config/config.js';
import { githubDeployments } from '../plugins/github.js';
import { slack } from '../plugins/slack.js';
import { useTestRepo, vaultKeys } from '../test/repo.js';
import { main } from './main.js';

const repo = useTestRepo();

const host: EnvTarget = {
	create: async () => {},
	list: async () => [],
	name: 'Host',
	update: async () => {},
};

const keys = vaultKeys({ A: {} }, new Map([['A', 'a']]));

/** Environments with and without keys, a host, Slack and a reason not to deploy. */
const config = () =>
	parseConfig(
		{
			environments: {
				app: {
					rollback: 'echo undo',
					deploy: 'echo app',
					keys: keys.app,
					reportTo: [slack()],
					syncKeysTo: host,
					url: 'https://acme.app',
				},
				demo: { deploy: 'echo demo', keys: keys.local, reportTo: [slack()] },
				local: { deploy: null, keys: keys.local },
				old: { deploy: 'echo old', disabled: 'moved to app' },
			},
		},
		'acme/app',
	);

/** A run whose menu answers come from `answers`, in order; it records each question and what it offered. */
function menuRun(answers: readonly (string | null)[]) {
	const asked: { readonly offered: readonly string[]; readonly question: string }[] = [];
	const left = [...answers];
	const choose: Context['choose'] = async <Value extends string>(
		question: string,
		choices: readonly Choice<Value>[],
	): Promise<Value | null> => {
		asked.push({
			offered: choices.map(({ hint, label, value }) => [value, label, hint].filter(Boolean).join(' | ')),
			question,
		});
		const answer = left.shift() ?? null;
		return choices.find(({ value }) => value === answer)?.value ?? null;
	};
	const run = { ...repo.context(), choose, loadConfig: async () => config() };
	return { asked, run };
}

describe('the menu without a command', () => {
	it('prints the help text without a terminal, or when asked for it', async () => {
		for (const answers of [[], ['help']]) {
			const { asked, run } = menuRun(answers);
			expect(await main([], run)).toBe(0);
			expect(run.output.join('')).toContain('owvy-ship changelog check');
			expect(asked.map(({ question }) => question)).toStrictEqual(['What do you want to run?']);
		}
	});

	it('rolls back the only environment that can be', async () => {
		const { asked, run } = menuRun(['rollback']);
		expect(await main([], run)).toBe(1);
		expect(asked).toHaveLength(1);
		expect(run.output.join('')).toContain('$ owvy-ship rollback app');
	});

	it('offers what a person runs by hand, and runs the pick as if typed', async () => {
		const { asked, run } = menuRun(['plan', 'app']);
		expect(await main([], run)).toBe(0);
		expect(asked).toStrictEqual([
			{
				offered: [
					'deploy | Deploy | check, deploy, tag and post',
					'plan | See what a deploy would do | deploy --dry-run',
					"pending | What's not deployed yet | merged since the last deploy",
					'keys | Keys | check, sync to the host, or write .env.local',
					'rollback | Roll back | put the deploy before back',
					"notify | Post the release again | send the last deploy's release post again",
					'help | Show every command',
				],
				question: 'What do you want to run?',
			},
			// `old` is disabled and `local` has no deploy commands; `demo` has no url, so nothing is beside it.
			{ offered: ['app | app | acme.app', 'demo | demo'], question: 'Plan a deploy of which environment?' },
		]);
		expect(run.output).toContain('\n$ owvy-ship deploy app --dry-run');
		expect(run.output.at(-1)).toContain('Dry run:');
		expect(repo.commands).toStrictEqual([]);
	});

	it('deploys the environment picked, which still asks before anything changes', async () => {
		const { asked, run } = menuRun(['deploy', 'demo']);
		expect(await main([], run)).toBe(1);
		expect(asked.at(-1)?.question).toBe('Deploy which environment?');
		expect(run.output).toContain('\n$ owvy-ship deploy demo');
		// The test terminal answers no to deploy's own question.
		expect(run.errors.at(-1)).toBe('Stopped. Nothing was changed.');
		expect(repo.commands).toStrictEqual([]);
	});

	it('lists what is pending for the environment picked, from every environment', async () => {
		const { asked, run } = menuRun(['pending', 'old']);
		await main([], run);
		expect(asked.at(-1)).toStrictEqual({
			offered: ['app | app | acme.app', 'demo | demo', 'local | local', 'old | old'],
			question: 'Since the last deploy of which environment?',
		});
		expect(run.output).toContain('\n$ owvy-ship pending old');
	});

	it('asks what to do with the keys, and offers only environments that can do it', async () => {
		const check = menuRun(['keys', 'check', 'local']);
		expect(await main([], check.run)).toBe(0);
		expect(check.asked.slice(1)).toStrictEqual([
			{
				offered: [
					'check | Check every required key has a value | env check',
					'sync | Write every key to the host now | env sync',
					'pull | Write .env.local for local work | env pull',
				],
				question: 'What about the keys?',
			},
			{ offered: ['app | app | acme.app', 'demo | demo', 'local | local'], question: "Which environment's keys?" },
		]);
		expect(check.run.output).toContain('\n$ owvy-ship env check local');
		expect(check.run.output.at(-1)).toBe('\nlocal: every required key is in vault/local (1 found).');

		// Only `app` syncs to a host, so it isn't asked.
		const sync = menuRun(['keys', 'sync']);
		expect(await main([], sync.run)).toBe(1);
		expect(sync.asked).toHaveLength(2);
		expect(sync.run.output).toContain('\n$ owvy-ship env sync app');
	});

	it('posts the last deploy of an environment that posts', async () => {
		const posting = menuRun(['notify', 'demo']);
		expect(await main([], posting.run)).toBe(1);
		expect(posting.asked.at(-1)).toStrictEqual({
			offered: ['app | app | acme.app', 'demo | demo'],
			question: 'Post the last deploy of which environment?',
		});
		expect(posting.run.output).toContain('\n$ owvy-ship notify demo');
	});

	it('prints the help text when a later question gets no answer', async () => {
		for (const answers of [
			['plan', null],
			['keys', null],
			['keys', 'pull', null],
		]) {
			const { asked, run } = menuRun(answers);
			expect(await main([], run)).toBe(0);
			expect(asked).toHaveLength(answers.length);
			expect(run.output.join('')).toContain('owvy-ship changelog check');
			expect(run.output.join('')).not.toContain('$ owvy-ship');
		}
	});

	it('says why it has nothing to offer', async () => {
		const bare = (answers: readonly string[]) => {
			const { run } = menuRun(answers);
			return {
				...run,
				loadConfig: async () =>
					parseConfig(
						{ environments: { app: { deploy: 'echo app', disabled: true }, other: { deploy: null } } },
						'acme/app',
					),
			};
		};
		const cases: readonly [readonly string[], string][] = [
			[['deploy'], 'No environment can be deployed: each is disabled or has no deploy commands in ship.config.ts.'],
			[['plan'], 'No environment can be deployed: each is disabled or has no deploy commands in ship.config.ts.'],
			[['keys', 'check'], 'No environment has keys in ship.config.ts.'],
			[['keys', 'sync'], 'No environment has both keys and syncKeysTo in ship.config.ts.'],
		];
		for (const [answers, message] of cases) {
			const run = bare(answers);
			expect(await main([], run)).toBe(1);
			expect(run.errors).toStrictEqual([message]);
		}

		const empty = { ...menuRun(['pending']).run, loadConfig: async () => parseConfig({}, 'acme/app') };
		expect(await main([], empty)).toBe(1);
		expect(empty.errors).toStrictEqual(['ship.config.ts has no environments.']);

		const noPosts = {
			...menuRun(['notify']).run,
			loadConfig: async () =>
				parseConfig({ environments: { app: { deploy: 'echo app', reportTo: [githubDeployments()] } } }, 'acme/app'),
		};
		expect(await main([], noPosts)).toBe(1);
		expect(noPosts.errors).toStrictEqual([
			'No environment reports to one that posts releases, such as slack(), in ship.config.ts.',
		]);
	});

	it('reports a config it cannot read', async () => {
		const { run } = menuRun(['deploy']);
		const broken = {
			...run,
			loadConfig: async () => {
				throw new Error('ship.config.ts: no such file');
			},
		};
		expect(await main([], broken)).toBe(1);
		expect(broken.errors).toStrictEqual(['owvy-ship: ship.config.ts: no such file']);
	});
});
