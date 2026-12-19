import type { EnvironmentOptions, ShipOptions } from '../config/config.js';

import { main } from '../cli/main.js';
import { slack } from '../plugins/slack.js';
import { useTestRepo, vaultKeys } from '../test/repo.js';

const repo = useTestRepo();

/** One environment whose deploy keeps a URL and whose rollback uses it. */
const config = (app: EnvironmentOptions = {}): ShipOptions => ({
	environments: {
		app: {
			afterDeploy: 'smoke',
			deploy: { run: 'echo https://build.example', saveAs: 'DEPLOYMENT_URL' },
			rollback: 'promote "$DEPLOYMENT_URL"',
			url: 'https://acme.app',
			...app,
		},
	},
	warnWhenChanged: ['db/**'],
});

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 13, 10, minute));

/** Commits `subject` as a merged change and deploys it, keeping `https://build.example/<subject>`. */
async function ship(subject: string, minute: number, file = 'app.txt'): Promise<string> {
	repo.write(file, subject);
	repo.commit(subject);
	repo.sh('push', '--quiet', 'origin', 'main');
	const deploy = { run: `echo https://build.example/${minute}`, saveAs: 'DEPLOYMENT_URL' };
	const run = repo.context({ config: config({ deploy }), now: at(minute) });
	expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
	return repo.sh('rev-parse', 'HEAD');
}

/** Forgets the commands that ran so far. */
const forget = (): void => {
	repo.commands.length = 0;
	repo.environments.length = 0;
};

const newestTag = (): string => repo.sh('tag', '--list', 'deploy/app/*', '--sort=-refname').split('\n', 1)[0] ?? '';

describe('rollback', () => {
	it('puts the deploy before back with what that deploy kept, records it and checks the site', async () => {
		const one = await ship('One (#1)', 1);
		repo.write('db/two.sql', 'two');
		repo.commit('Tidy');
		const tidy = repo.sh('rev-parse', '--short', 'HEAD');
		const two = await ship('Two (#2)', 2, 'db/one.sql');
		forget();
		const run = repo.context({ config: config(), now: at(3) });
		expect(await main(['rollback', 'app', '--yes'], run)).toBe(0);

		expect(repo.commands).toStrictEqual(['promote "$DEPLOYMENT_URL"', 'smoke']);
		const given = { DEPLOYMENT_URL: 'https://build.example/1', SHIP_COMMIT: one };
		expect(repo.environments).toStrictEqual([given, given]);
		expect(run.output).toContain(
			[
				`acme.app is on ${two.slice(0, 7)}, deployed 2026-12-13 10:02 UTC.`,
				`It goes back to ${one.slice(0, 7)}, deployed 2026-12-13 10:01 UTC (tag deploy/app/2026-12-13-100100).`,
				'',
				'No longer live:',
				'  #2  Two',
				`  ${tidy}  Tidy`,
				'',
				"!! These files from warnWhenChanged differ. A rollback doesn't undo what they did, such as a database migration:",
				'  db/one.sql',
				'  db/two.sql',
			].join('\n'),
		);
		const output = run.output.join('\n');
		expect(output).toContain('==> app rollback 1/1: promote "$DEPLOYMENT_URL"');
		expect(output).toContain('==> app after rollback 1/1: smoke');
		expect(run.output.at(-1)).toBe(
			`\nDone: acme.app is back on ${one.slice(0, 7)}. main still has what went offline: revert or fix it there, or the next deploy brings it back.`,
		);
		expect(repo.sh('tag', '--list', '--format=%(contents)', newestTag())).toBe(
			'Deployed to acme.app\n\nDEPLOYMENT_URL: https://build.example/1',
		);
		expect(newestTag()).toBe('deploy/app/2026-12-13-100300');
		expect(repo.sh('rev-parse', `${newestTag()}^0`)).toBe(one);
		expect(repo.sh('ls-remote', 'origin', `refs/tags/${newestTag()}`)).not.toBe('');
		// The default branch and the checkout stay as they were.
		expect(repo.sh('rev-parse', 'origin/main', 'HEAD')).toBe(`${two}\n${two}`);
	});

	it('goes further back the second time, forward again by name, and says when nothing is left', async () => {
		const one = await ship('One (#1)', 1);
		await ship('Two (#2)', 2);
		const three = await ship('Three (#3)', 3);
		for (const minute of [4, 5]) {
			expect(await main(['rollback', 'app', '--yes'], repo.context({ config: config(), now: at(minute) }))).toBe(0);
		}
		expect(repo.sh('rev-parse', `${newestTag()}^0`)).toBe(one);

		const none = repo.context({ config: config(), now: at(6) });
		expect(await main(['rollback', 'app', '--yes'], none)).toBe(1);
		expect(none.errors.join('')).toContain('before deploy/app/2026-12-13-100500 is recorded');

		forget();
		const forward = repo.context({ config: config(), now: at(7) });
		expect(await main(['rollback', 'app', three.slice(0, 8), '--yes'], forward)).toBe(0);
		expect(forward.output.join('\n')).toContain('Live again:\n  #3  Three\n  #2  Two');
		expect(forward.output.join('\n')).not.toContain('warnWhenChanged');
		expect(forward.output.at(-1)).toBe(`\nDone: acme.app is back on ${three.slice(0, 7)}.`);
		expect(repo.environments[0]?.['DEPLOYMENT_URL']).toBe('https://build.example/3');
	});

	it('takes a tag, and refuses what is live already, never deployed or not a commit', async () => {
		await ship('One (#1)', 1);
		await ship('Two (#2)', 2);
		const start = repo.sh('rev-list', '--max-parents=0', 'HEAD');
		// Ten more, older ones, and a tag that isn't a deploy's.
		for (const second of [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]) {
			repo.sh('tag', `deploy/app/2026-12-12-0000${second}`, 'HEAD~1');
		}
		repo.sh('tag', 'deploy/app/notes', start);
		// The ten newest: two real deploys and the eight newest of the ten more.
		const newest = [
			'deploy/app/2026-12-13-100200',
			'deploy/app/2026-12-13-100100',
			...[19, 18, 17, 16, 15, 14, 13, 12].map((second) => `deploy/app/2026-12-12-0000${second}`),
		];
		const list = newest.map((tag) => `  ${tag}`).join('\n');
		const refused = {
			[start]: `${start} was never deployed there. Name one of these:\n${list}`,
			'': 'What to roll back to must be a commit, branch or tag, not "".',
			'deploy/app/2026-12-13-100200': 'acme.app is on deploy/app/2026-12-13-100200 already.',
			nothing: 'nothing was never deployed there.',
		};
		for (const [wanted, message] of Object.entries(refused)) {
			const run = repo.context({ config: config() });
			expect(await main(['rollback', 'app', wanted, '--yes'], run)).toBe(1);
			expect(run.errors.join('')).toContain(message);
			expect(run.errors.join('')).not.toContain('000011');
		}

		const run = repo.context({ config: config(), now: at(3) });
		expect(await main(['rollback', 'app', 'deploy/app/2026-12-13-100100', '--yes'], run)).toBe(0);
	});

	it('stops without a rollback command, a recorded deploy, or a yes, and when disabled', async () => {
		const refused: [EnvironmentOptions, string][] = [
			[{ rollback: [] }, 'acme.app has no rollback commands. Set environments.app.rollback'],
			[{ disabled: 'moving' }, "acme.app is disabled (moving), so it can't be rolled back either."],
			[{}, 'No deploy of acme.app is recorded'],
		];
		for (const [app, message] of refused) {
			const run = repo.context({ config: config(app) });
			expect(await main(['rollback', 'app', '--yes'], run)).toBe(1);
			expect(run.errors.join('')).toContain(message);
		}

		await ship('One (#1)', 1);
		await ship('Two (#2)', 2);
		forget();
		const asked: string[] = [];
		const run = {
			...repo.context({ config: config() }),
			confirm: async (question: string) => {
				asked.push(question);
				return false;
			},
		};
		expect(await main(['rollback', 'app'], run)).toBe(1);
		expect(asked).toStrictEqual([`\nRoll acme.app back to ${repo.sh('rev-parse', '--short', 'HEAD~1')}\nGo on?`]);
		expect(run.errors.join('')).toContain('Stopped. Nothing was changed.');
		const typed = repo.context({ config: config({ confirmByTyping: true }) });
		expect(await main(['rollback', 'app', '--yes'], typed)).toBe(1);
		expect(typed.errors.join('')).toContain('pass --confirm app');
		expect(repo.commands).toStrictEqual([]);
		const confirmed = repo.context({ config: config({ confirmByTyping: true }), now: at(3) });
		expect(await main(['rollback', 'app', '--confirm', 'app'], confirmed)).toBe(0);
	});

	it('prints the plan of a dry run and changes nothing', async () => {
		await ship('One (#1)', 1);
		await ship('Two (#2)', 2);
		forget();
		const run = repo.context({ config: config() });
		expect(await main(['rollback', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toBe(
			[
				'',
				'Dry run: no command ran, no secret was read and nothing was changed.',
				'',
				'Roll back acme.app:',
				'  1. promote "$DEPLOYMENT_URL"',
				'  then tag the commit deploy/app/<time>',
				'',
				'Then check it:',
				'  1. smoke',
			].join('\n'),
		);
		const unchecked = repo.context({ config: config({ afterDeploy: [] }) });
		expect(await main(['rollback', 'app', '--dry-run'], unchecked)).toBe(0);
		expect(unchecked.output.at(-1)).toMatch(/then tag the commit deploy\/app\/<time>$/);
		expect(repo.commands).toStrictEqual([]);
		expect(newestTag()).toBe('deploy/app/2026-12-13-100200');
	});

	it("stops before anything changes when the old deploy didn't keep what rollback needs", async () => {
		await main(['record', 'app'], repo.context({ config: config(), now: at(0) }));
		const recorded = repo.sh('rev-parse', '--short', 'HEAD');
		await ship('One (#1)', 1);
		forget();
		const two = config({
			deploy: ['build', { run: 'echo url', saveAs: 'DEPLOYMENT_URL' }, { run: 'echo id', saveAs: 'ID' }],
			rollback: ['promote "$DEPLOYMENT_URL" $ID'],
		});
		const run = repo.context({ config: two });
		expect(await main(['rollback', 'app', '--yes'], run)).toBe(1);
		expect(run.errors.join('')).toContain(
			`Nothing was changed: deploy/app/2026-12-13-100000 doesn't say its DEPLOYMENT_URL, ID, which rollback needs. It was recorded without it, such as before rollback was set up. Roll back by hand, then record it: owvy-ship record <env> ${recorded}`,
		);
		expect(run.errors.join('')).toMatch(new RegExp(String.raw`record <env> ${recorded}\s*$`));
		expect(repo.commands).toStrictEqual([]);
		// A host that finds the old version by its commit needs nothing kept.
		const byCommit = config({ rollback: 'redeploy "$SHIP_COMMIT"' });
		expect(await main(['rollback', 'app', '--yes'], repo.context({ config: byCommit, now: at(2) }))).toBe(0);
	});

	it('reads the keys its steps use, and records nothing when a rollback command fails', async () => {
		await ship('One (#1)', 1);
		await ship('Two (#2)', 2);
		forget();
		const keys = vaultKeys({ TOKEN: {} }, new Map([['TOKEN', 'abc']]));
		const withKeys = config({
			keys: keys.app,
			rollback: [{ env: { TOKEN: keys.TOKEN }, run: 'login' }, 'fail promote'],
		});
		const run = repo.context({ config: withKeys, now: at(3) });
		expect(await main(['rollback', 'app', '--yes'], run)).toBe(1);
		expect(repo.environments[0]).toMatchObject({ TOKEN: 'abc' });
		expect(run.errors.join('')).toContain('`fail promote` exited with 3. acme.app may be half rolled back; check it.');
		expect(newestTag()).toBe('deploy/app/2026-12-13-100200');
	});

	it('tells Slack what is no longer live, or that the site fails its checks', async () => {
		const one = await ship('One (#1)', 1);
		const two = await ship('Two (#2)', 2);
		const texts: string[] = [];
		const slackApi: typeof fetch = async (_url, init) => {
			texts.push(init?.body instanceof URLSearchParams ? (init.body.get('text') ?? '') : '');
			return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
		};
		const options = { env: { SLACK_BOT_TOKEN: 'xoxb-test' }, fetch: slackApi };
		const link = (sha: string): string => `<https://github.com/acme/app/commit/${sha.slice(0, 7)}|${sha.slice(0, 7)}>`;
		const good = repo.context({ ...options, config: config({ reportTo: [slack()] }), now: at(3) });
		expect(await main(['rollback', 'app', '--yes'], good)).toBe(0);
		expect(texts).toStrictEqual([
			`:rewind: *acme.app is back on an earlier deploy*: ${link(one)}, instead of ${link(two)} · no longer live: <https://github.com/acme/app/pull/2|#2>`,
		]);

		const forward = { ...options, config: config({ reportTo: [slack()] }), now: at(4) };
		expect(await main(['rollback', 'app', two, '--yes'], repo.context(forward))).toBe(0);
		expect(texts.at(-1)).toBe(
			`:rewind: *acme.app is back on an earlier deploy*: ${link(two)}, instead of ${link(one)}`,
		);

		const broken = config({ afterDeploy: 'fail smoke', reportTo: [slack()] });
		const bad = repo.context({ ...options, config: broken, now: at(5) });
		expect(await main(['rollback', 'app', '--yes'], bad)).toBe(1);
		expect(bad.errors.join('')).toContain('!! acme.app is rolled back, but `fail smoke` exited with 3.');
		expect(texts.at(-1)).toContain('to acme.app failed: it is live, but `fail smoke` exited with 3.');

		const failing = config({ reportTo: [slack()], rollback: 'fail undo' });
		const run = repo.context({ ...options, config: failing, now: at(6) });
		expect(await main(['rollback', 'app', two, '--yes'], run)).toBe(1);
		expect(texts.at(-1)).toContain('failed: rolling it back failed: `fail undo` exited with 3.');
	});

	it("says how to record a rollback that origin didn't take", async () => {
		const one = await ship('One (#1)', 1);
		await ship('Two (#2)', 2);
		// The tag of this time exists already, so git refuses to make it again.
		repo.sh('tag', 'deploy/app/2026-12-13-100002', one);
		const run = repo.context({ config: config(), now: new Date(Date.UTC(2026, 11, 13, 10, 0, 2)) });
		expect(await main(['rollback', 'app', '--yes'], run)).toBe(0);
		expect(run.errors.join('')).toMatch(
			new RegExp(String.raw`already exists\nRecord it once origin takes the tag: owvy-ship record app ${one}$`),
		);
	});
});
