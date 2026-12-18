import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { main } from '../cli/main.js';
import { useTestRepo } from '../test/repo.js';

const repo = useTestRepo();

describe('deploy', () => {
	it('posts the release once live, and one line when a deploy fails', async () => {
		const texts: string[] = [];
		const env = { SLACK_BOT_TOKEN: 'xoxb-test' };
		const slack: typeof fetch = async (_url, init) => {
			texts.push(init?.body instanceof URLSearchParams ? (init.body.get('text') ?? '') : '');
			return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
		};
		const run = repo.context({ env, fetch: slack });
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(run.output).toContain('Posted the release to #release.');
		expect(run.waits).toStrictEqual(['Posting to #release']);
		expect(texts).toHaveLength(1);

		expect(await main(['deploy', 'loud', '--yes'], run)).toBe(1);
		expect(texts.at(-1)).toContain('fail loudly');

		const refused: typeof fetch = async () => new Response('{"ok":false,"error":"channel_not_found"}');
		const failing = repo.context({ env, fetch: refused });
		expect(await main(['deploy', 'loud', '--yes'], failing)).toBe(1);
		expect(failing.errors.join('\n')).toContain('!! Could not tell #release the deploy failed: ');
		const later = repo.context({ env, fetch: refused, now: new Date('2026-12-13T11:00:00Z') });
		expect(await main(['deploy', 'app', '--yes'], later)).toBe(0);
		expect(later.errors.at(-1)).toContain('!! acme.app is live, but the #release post failed: ');
	});

	it('deploys a clean main, records it, and stops on a failed command', async () => {
		const run = repo.context();
		repo.write('dirty.txt', 'x');
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Commit or stash your changes first.');
		rmSync(path.join(repo.root(), 'dirty.txt'));

		expect(await main(['deploy', 'app'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Stopped. Nothing was changed.');
		expect(repo.commands).toStrictEqual([]);

		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(repo.commands).toStrictEqual(['echo deploy']);
		expect(repo.sh('tag', '--list', 'deploy/app/*')).toBe('deploy/app/2026-12-13-102030');
		expect(run.errors.join('\n')).toContain('No #release post this time: SLACK_BOT_TOKEN is not set.');

		expect(await main(['deploy', 'bad', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('`fail` exited with 3.');
		expect(repo.sh('tag', '--list', 'deploy/bad/*')).toBe('');
	});

	it('deploys an anyBranch environment from another branch, and nothing that depends on main', async () => {
		const run = repo.context();
		repo.sh('switch', '--quiet', '-c', 'try-it');
		repo.write('page.txt', 'new');
		repo.commit('Try a page');

		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe("Switch to main first.\nmain doesn't match origin/main: pull or push first.");
		expect(await main(['deploy', 'late', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Switch to main first.');

		repo.write('dirty.txt', 'x');
		expect(await main(['deploy', 'preview', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('Commit or stash your changes first.');
		rmSync(path.join(repo.root(), 'dirty.txt'));

		expect(await main(['deploy', 'preview', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).not.toContain('It would stop at once');

		// The question names the branch, so a deploy from the wrong one shows before anything runs.
		const questions: string[] = [];
		const declined = {
			...run,
			confirm: async (question: string) => {
				questions.push(question);
				return false;
			},
		};
		const commit = repo.sh('log', '-1', '--format=%h %s');
		expect(await main(['deploy', 'preview'], declined)).toBe(1);
		expect(questions.at(-1)).toBe(`\nDeploy to preview\n  branch  try-it\n  commit  ${commit}\nGo on?`);
		repo.sh('switch', '--quiet', '--detach');
		expect(await main(['deploy', 'preview'], declined)).toBe(1);
		expect(questions.at(-1)).toBe(`\nDeploy to preview\n  branch  none (detached HEAD)\n  commit  ${commit}\nGo on?`);
		expect(repo.commands).toStrictEqual([]);

		expect(await main(['deploy', 'preview', '--yes'], run)).toBe(0);
		expect(repo.commands).toStrictEqual(['echo preview']);
		expect(repo.sh('tag', '--list', 'deploy/preview/*')).toBe('deploy/preview/2026-12-13-102030');
	});

	it('reads secrets and asks before the long checks, then deploys dependsOn and verifies', async () => {
		const unset = repo.context();
		expect(await main(['deploy', 'prod', '--confirm', 'prod'], unset)).toBe(1);
		expect(unset.errors.at(-1)).toContain('Stopped before anything changed: TOKEN');
		expect(repo.commands).toStrictEqual([]);

		const run = repo.context({ env: { SHIP_TEST_TOKEN: 's3cret' } });
		expect(await main(['deploy', 'prod', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('pass --confirm prod');
		expect(repo.commands).toStrictEqual([]);
		expect(repo.sh('tag', '--list')).toBe('');

		repo.commands.length = 0;
		expect(await main(['deploy', 'prod', '--confirm', 'prod'], run)).toBe(1);
		expect(repo.commands).toStrictEqual(['echo check', 'echo deploy', 'echo prod', 'fail verify']);
		expect(repo.environments.at(-2)).toStrictEqual({ TOKEN: 's3cret' });
		expect(repo.sh('tag', '--list').split('\n')).toStrictEqual([
			'deploy/app/2026-12-13-102030',
			'deploy/prod/2026-12-13-102030',
		]);
		expect(run.errors.at(-1)).toBe('!! prod is LIVE, but `fail verify` exited with 3. To undo it: vercel rollback');
		expect([...run.output, ...run.errors].join('\n')).not.toContain('s3cret');
	});

	it('skips beforeDeploy for an emergency fix, and says so in the question', async () => {
		const questions: string[] = [];
		const run = {
			...repo.context({ env: { SHIP_TEST_TOKEN: 's3cret' } }),
			ask: async (question: string) => {
				questions.push(question);
				return 'prod';
			},
		};
		expect(await main(['deploy', 'prod', '--skip-before-deploy', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('Before deploy: skipped (--skip-before-deploy):\n  1. echo check\n');
		expect(await main(['deploy', 'prod', '--skip-before-deploy'], run)).toBe(1);
		expect(questions.at(-1)).toBe(
			`\nDeploy to acme.app, then prod\n  branch  main\n  commit  ${repo.sh('log', '-1', '--format=%h %s')}\n  WITHOUT beforeDeploy (echo check)\nType prod to go on: `,
		);
		expect(repo.commands).toStrictEqual(['echo deploy', 'echo prod', 'fail verify']);
	});

	it('carries on when origin refuses the deploy tag, since the environment is already live', async () => {
		const hook = path.join(path.dirname(repo.root()), 'origin.git', 'hooks', 'pre-receive');
		writeFileSync(
			hook,
			'#!/bin/sh\nwhile read old new ref; do case "$ref" in refs/tags/*) echo "tags are protected" >&2; exit 1;; esac; done\n',
		);
		chmodSync(hook, 0o755);
		const run = repo.context();
		const head = repo.sh('rev-parse', 'HEAD');
		const hash = repo.sh('log', '-1', '--format=%h');
		expect(await main(['deploy', 'late', '--yes'], run)).toBe(0);
		expect(repo.commands).toStrictEqual(['echo preview', 'echo late']);
		expect(run.errors).toHaveLength(2);
		expect(run.errors[0]).toMatch(
			/^!! preview is live, but its deploy wasn't recorded: Command failed: git push .+tags are protected/su,
		);
		expect(run.errors[0]).toMatch(
			new RegExp(
				String.raw`failed to push some refs to '[^']+'\nRecord it once origin takes the tag: owvy-ship record preview ${head}$`,
				'u',
			),
		);
		expect(run.errors[1]).toMatch(
			new RegExp(
				String.raw`^!! late is live, .+\nRecord it once origin takes the tag: owvy-ship record late ${head}$`,
				'su',
			),
		);
		expect(run.output.at(-1)).toBe(`\nDone: ${hash} is on preview, then late.`);
	});

	it('refuses a disabled environment, and one that depends on it, with the reason', async () => {
		const run = repo.context();
		expect(await main(['deploy', 'paused', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'paused is disabled (Neon migration until Friday). Remove environments.paused.disabled in ship.config.ts to deploy it again.',
		);
		expect(await main(['deploy', 'after', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('paused is disabled');
		expect(repo.commands).toStrictEqual([]);
	});

	it('prints the plan of a deploy with --dry-run, and runs, reads and records nothing', async () => {
		const run = repo.context();
		expect(await main(['deploy', 'prod', '--dry-run'], run)).toBe(0);
		expect(repo.commands).toStrictEqual([]);
		expect(repo.sh('tag', '--list')).toBe('');
		expect(run.output.at(-1)).toBe(
			[
				'',
				'Dry run: what `deploy` would do. No command ran, no secret was read and nothing was deployed.',
				'',
				'Before anything changes:',
				'  read TOKEN for `echo prod` from env:SHIP_TEST_TOKEN',
				'  ask you to type prod (or pass --confirm prod)',
				'',
				'Before deploy:',
				'  1. echo check',
				'',
				'Deploy acme.app:',
				'  1. echo deploy',
				'  then tag the commit deploy/app/<time>',
				'',
				'Deploy prod:',
				'  1. echo prod',
				'  then tag the commit deploy/prod/<time>',
				'',
				'After deploy of prod (if one fails: vercel rollback):',
				'  1. fail verify',
				'',
				'No release post.',
			].join('\n'),
		);

		repo.write('.gitignore', '/.next-e2e/\n');
		expect(await main(['deploy', 'hosted', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain(
			[
				'It would stop at once:',
				'  !! Commit or stash your changes first.',
				"  !! `vercel deploy` uploads the folder from disk and doesn't read .gitignore. Add these, or folders that hold them, to .vercelignore: /.next-e2e",
				'',
				'Before anything changes:',
				'  check the Vercel CLI sign-in: vercel whoami',
				'  ask you to confirm (or pass --yes)',
			].join('\n'),
		);
		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		expect(run.output.at(-1)).toContain('  read the Slack token from env:SLACK_BOT_TOKEN\n');
		expect(run.output.at(-1)).toMatch(/Then post the release to #release\.$/u);
		expect(repo.commands).toStrictEqual([]);
	});

	it('checks .vercelignore and the sign-in of the CLIs the commands use before anything else', async () => {
		const run = repo.context();
		repo.write('.gitignore', '/.next-e2e/\n');
		repo.commit('Ignore e2e builds');
		repo.sh('push', '--quiet', 'origin', 'main');
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toContain('Add these, or folders that hold them, to .vercelignore: /.next-e2e');
		expect(repo.commands).toStrictEqual([]);

		repo.write('.vercelignore', '/.next-e2e\n');
		repo.commit('Keep e2e builds out of deploys');
		repo.sh('push', '--quiet', 'origin', 'main');
		repo.signedOut.add('vercel whoami');
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			"Stopped before anything changed: the Vercel CLI isn't signed in. Run `vercel login`, then deploy again.",
		);
		expect(repo.commands).toStrictEqual(['vercel whoami']);

		repo.signedOut.clear();
		repo.notInstalled.add('vercel whoami');
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			"Stopped before anything changed: the Vercel CLI isn't installed. Install it (npm install -g vercel), then deploy again.",
		);

		repo.notInstalled.clear();
		repo.commands.length = 0;
		expect(await main(['deploy', 'hosted', '--yes'], run)).toBe(0);
		expect(repo.commands).toStrictEqual(['vercel whoami', 'echo long', 'vercel deploy --prod']);
	});
});

/** Replaces ship.config.ts with these environments (JavaScript source), committed and pushed. */
function useEnvironments(environments: string): void {
	repo.write('ship.config.ts', `export default { notify: { slack: {} }, environments: ${environments} };\n`);
	repo.commit('Change the environments');
	repo.sh('push', '--quiet', 'origin', 'main');
}

describe('where a deploy stops', () => {
	it('asks once with what ships, and says where it went', async () => {
		const questions: string[] = [];
		const run = {
			...repo.context(),
			confirm: async (question: string) => {
				questions.push(question);
				return true;
			},
		};
		const hash = repo.sh('log', '-1', '--format=%h');
		const commit = repo.sh('log', '-1', '--format=%h %s');
		expect(await main(['deploy', 'preview', '--skip-before-deploy'], run)).toBe(0);
		expect(questions).toStrictEqual([`\nDeploy to preview\n  branch  main\n  commit  ${commit}\nGo on?`]);
		expect(run.output.at(-1)).toBe(`\nDone: ${hash} is on preview.`);
		expect(run.output[0]).toBe('No deploy of preview is recorded yet. `owvy-ship record` records one as a git tag.');
		expect(run.errors).toStrictEqual([]);

		const later = {
			...repo.context({ now: new Date('2026-12-13T11:00:00Z') }),
			confirm: run.confirm,
		};
		expect([await main(['deploy', 'late'], later), later.errors]).toStrictEqual([0, []]);
		expect(questions.at(-1)).toBe(`\nDeploy to preview, then late\n  branch  main\n  commit  ${commit}\nGo on?`);
		expect(later.output[0]).toBe('No deploy of late is recorded yet. `owvy-ship record` records one as a git tag.');
		expect(later.output.at(-1)).toBe(`\nDone: ${hash} is on preview, then late.`);

		const again = repo.context({ now: new Date('2026-12-13T12:00:00Z') });
		expect(await main(['deploy', 'preview', '--yes'], again)).toBe(0);
		expect(again.output[0]).toMatch(/^Last deploy of preview: .+ \(tag deploy\/preview\/2026-12-13-110000\)\n/u);
	});

	it('runs beforeDeploy first and stops there when it fails', async () => {
		useEnvironments("{ app: { beforeDeploy: ['echo lint', 'fail tests'], deploy: 'echo deploy' }, empty: {} }");
		const run = repo.context();
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.output).toContain('\n==> Before deploy 2/2: fail tests');
		expect(run.errors.at(-1)).toBe('Stopped before anything changed: `fail tests` exited with 3 (above).');
		expect(repo.commands).toStrictEqual(['echo lint', 'fail tests']);
		expect(repo.sh('tag', '--list')).toBe('');

		expect(await main(['deploy', 'empty', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('empty has no deploy commands. Set environments.empty.deploy in ship.config.ts.');
	});

	it('runs code steps with their env, and stops where one throws', async () => {
		useEnvironments(
			"{ app: { beforeDeploy: { env: { MODE: 'live' }, name: 'vercel check in code', run: async (step) => { step.print('mode ' + step.env.MODE + (step.rootDirectory === process.cwd() ? ' in cwd' : ' in repo')); await step.waitFor('Counting', async () => step.runCommand('echo inside', { A: '1' })); } }, deploy: [{ name: 'refuse', run: async () => { throw new Error('the database said no'); } }, 'echo never'] } }",
		);
		const dry = repo.context();
		expect(await main(['deploy', 'app', '--dry-run'], dry)).toBe(0);
		expect(dry.output.at(-1)).toContain('Before deploy:\n  1. vercel check in code\n');
		expect(dry.output.at(-1)).not.toContain('vercel whoami');

		const run = repo.context();
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.output).toContain('\n==> Before deploy 1/1: vercel check in code');
		expect(run.output).toContain('mode live in repo');
		expect(run.waits).toContain('Counting');
		expect(repo.commands).toStrictEqual(['echo inside']);
		expect(repo.environments).toStrictEqual([{ A: '1' }]);
		expect(run.errors).toStrictEqual(['the database said no', '`refuse` failed. app may be half deployed; check it.']);
		expect(repo.sh('tag', '--list')).toBe('');
	});

	it('checks the commands a code step says it runs, and reads the number it resolves to as an exit code', async () => {
		useEnvironments(
			"{ app: { deploy: { commands: ['vercel deploy'], name: 'ship it', run: async (step) => step.runCommand('vercel deploy') }, afterDeploy: { name: 'smoke', run: async (step) => step.runCommand('fail smoke') } } }",
		);
		const dry = repo.context();
		expect(await main(['deploy', 'app', '--dry-run'], dry)).toBe(0);
		expect(dry.output.at(-1)).toContain('  check the Vercel CLI sign-in: vercel whoami');
		expect(dry.output.at(-1)).toContain('Deploy app:\n  1. ship it\n');

		const run = repo.context();
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(repo.commands).toStrictEqual(['vercel whoami', 'vercel deploy', 'fail smoke']);
		expect(run.errors.at(-1)).toBe('!! app is LIVE, but `smoke` exited with 3.');
	});

	it('ships only the commit that was checked', async () => {
		useEnvironments("{ app: { beforeDeploy: 'echo check', deploy: 'echo deploy' } }");
		const dirtying = {
			...repo.context(),
			runCommand: async (command: string) => {
				repo.commands.push(command);
				repo.write('during-checks.txt', 'x');
				return 0;
			},
		};
		const moved =
			'Stopped before anything changed: the checkout changed while the checks ran. Only the commit that was checked may ship; go back to it and deploy again.';
		expect(await main(['deploy', 'app', '--yes'], dirtying)).toBe(1);
		expect(dirtying.errors.at(-1)).toBe(moved);
		expect(repo.commands).toStrictEqual(['echo check']);
		rmSync(path.join(repo.root(), 'during-checks.txt'));

		const committing = {
			...repo.context(),
			runCommand: async (command: string) => {
				repo.commands.push(command);
				repo.write('during-checks.txt', 'x');
				repo.commit('Sneak in a change');
				return 0;
			},
		};
		expect(await main(['deploy', 'app', '--yes'], committing)).toBe(1);
		expect(committing.errors.at(-1)).toBe(moved);
		expect(repo.sh('tag', '--list')).toBe('');
	});

	it('names what is half deployed and what was not changed', async () => {
		useEnvironments(
			"{ first: { deploy: 'fail first' }, second: { dependsOn: ['first'], deploy: 'echo second' }, live: { deploy: 'echo live', afterDeploy: 'fail smoke' } }",
		);
		const posted: string[] = [];
		const slack: typeof fetch = async () => {
			posted.push('post');
			return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
		};
		const run = repo.context({ env: { SLACK_BOT_TOKEN: 'xoxb-test' }, fetch: slack });
		expect(await main(['deploy', 'second', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			"`fail first` exited with 3. first may be half deployed; check it. second wasn't changed.",
		);
		expect(await main(['deploy', 'first', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('`fail first` exited with 3. first may be half deployed; check it.');

		expect(await main(['deploy', 'live', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe('!! live is LIVE, but `fail smoke` exited with 3.');
		expect(repo.sh('tag', '--list', 'deploy/live/*')).toBe('deploy/live/2026-12-13-102030');
		// None of them posts to Slack, so nothing is posted and nothing warns.
		expect([posted, run.errors.filter((line) => line.includes('#release'))]).toStrictEqual([[], []]);
	});
});

describe('checking before it goes live, and rolling back', () => {
	const steps = `deploy: [{ run: 'echo https://new.acme.app', saveAs: 'URL' }, { run: 'echo check', env: { MODE: 'smoke' } }, 'echo promote']`;
	const tagged = () =>
		repo
			.sh('tag', '--list', 'deploy/app/*')
			.split('\n')
			.map((tag) => `${tag.slice('deploy/app/'.length)} ${repo.sh('log', '-1', '--format=%s', tag)}`);

	it('gives later steps what a command printed, and stops before going live when a check fails', async () => {
		useEnvironments(
			`{ app: { ${steps}, afterDeploy: 'echo live' }, stuck: { deploy: [{ run: 'echo https://new.acme.app', saveAs: 'URL' }, 'fail check', 'echo promote'] }, silent: { deploy: [{ run: 'true', saveAs: 'URL' }, 'echo promote'] }, own: { deploy: [{ run: 'echo a', saveAs: 'URL' }, { run: 'echo b', env: { URL: 'mine' } }] } }`,
		);
		const run = repo.context();
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(0);
		expect(repo.commands).toStrictEqual(['echo https://new.acme.app', 'echo check', 'echo promote', 'echo live']);
		const url = { URL: 'https://new.acme.app' };
		expect(repo.environments).toStrictEqual([{}, { ...url, MODE: 'smoke' }, url, url]);

		repo.commands.length = 0;
		expect(await main(['deploy', 'stuck', '--yes'], run)).toBe(1);
		expect(repo.commands).toStrictEqual(['echo https://new.acme.app', 'fail check']);
		expect(repo.sh('tag', '--list', 'deploy/stuck/*')).toBe('');

		expect(await main(['deploy', 'silent', '--yes'], run)).toBe(1);
		expect(run.errors.slice(-2)).toStrictEqual([
			'It printed nothing to keep as URL.',
			'`true` failed. silent may be half deployed; check it.',
		]);

		expect(await main(['deploy', 'own', '--yes'], run)).toBe(0);
		expect(repo.environments.at(-1)).toStrictEqual({ URL: 'mine' });
	});

	it('rolls back when a check of the live site fails, and records the version before as live', async () => {
		useEnvironments(
			`{ app: { ${steps}, afterDeploy: 'fail live', rollback: 'echo undo', rollbackHint: 'by hand', notify: true } }`,
		);
		await main(['record', 'app'], repo.context());
		repo.write('page.txt', 'new');
		repo.commit('Add a page');
		repo.sh('push', '--quiet', 'origin', 'main');
		const texts: string[] = [];
		const run = repo.context({
			env: { SLACK_BOT_TOKEN: 'xoxb-test' },
			fetch: async (_url, init) => {
				texts.push(init?.body instanceof URLSearchParams ? (init.body.get('text') ?? '') : '');
				return Response.json({ channel: 'C1', ok: true, ts: '1.2' });
			},
			now: new Date('2026-12-14T10:00:59Z'),
		});
		repo.environments.length = 0;
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(repo.commands.at(-1)).toBe('echo undo');
		expect(repo.environments.at(-1)).toStrictEqual({ URL: 'https://new.acme.app' });
		expect(run.errors).toStrictEqual([
			'!! `fail live` exited with 3. Rolling app back.',
			'app was rolled back to the version before, because `fail live` exited with 3.',
		]);
		expect(texts).toHaveLength(1);
		expect(texts[0]).toContain('`fail live` failed once it was live, so it was rolled back.');
		const first = repo.sh('log', '-1', '--format=%s', 'HEAD~1');
		expect(tagged()).toStrictEqual([
			`2026-12-13-102030 ${first}`,
			'2026-12-14-100059 Add a page',
			`2026-12-14-100100 ${first}`,
		]);
		expect(repo.sh('rev-parse', 'deploy/app/2026-12-14-100100^0')).toBe(repo.sh('rev-parse', 'HEAD~1'));

		// What was rolled back is waiting again.
		await main(['pending', 'app'], run);
		expect(run.output.at(-1)).toContain('1 commit without a pull request:');
	});

	it('says so when the rollback fails, or there is no earlier deploy to record', async () => {
		useEnvironments(
			`{ app: { deploy: 'echo a', afterDeploy: 'fail live', rollback: ['fail undo', 'echo never'], rollbackHint: 'by hand' }, first: { deploy: 'echo b', afterDeploy: 'fail live', rollback: 'echo undo' } }`,
		);
		const run = repo.context();
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(run.errors.at(-1)).toBe(
			'!! app may still be LIVE with the new version: `fail live` exited with 3, and rolling it back failed too: `fail undo` exited with 3. To undo it: by hand',
		);
		expect(repo.commands).not.toContain('echo never');
		expect(tagged()).toHaveLength(1);

		expect(await main(['deploy', 'first', '--yes'], run)).toBe(1);
		expect(run.errors.at(-2)).toBe(
			"!! first was rolled back, but that isn't recorded: no deploy before it is recorded.\nRecord the commit that is live now: owvy-ship record first <commit>",
		);
	});

	it('checks every environment, but rolls nothing back when someone stops a check', async () => {
		useEnvironments(
			`{ demo: { deploy: 'echo demo', afterDeploy: 'fail demo', rollback: 'echo undo demo' }, app: { dependsOn: ['demo'], deploy: 'echo app', afterDeploy: 'fail app', rollback: 'echo undo app' } }`,
		);
		const run = repo.context();
		expect(await main(['deploy', 'app', '--yes'], run)).toBe(1);
		expect(repo.commands.slice(2)).toStrictEqual(['fail demo', 'echo undo demo', 'fail app', 'echo undo app']);
		expect(run.errors.at(-1)).toBe(
			[
				'demo was rolled back to the version before, because `fail demo` exited with 3.',
				'app was rolled back to the version before, because `fail app` exited with 3.',
			].join('\n'),
		);

		repo.commands.length = 0;
		const later = repo.context({ now: new Date('2026-12-15T10:00:00Z') });
		const stopped = {
			...later,
			runCommand: async (command: string) => {
				repo.commands.push(command);
				return command.startsWith('fail') ? 130 : 0;
			},
		};
		expect(await main(['deploy', 'app', '--yes'], stopped)).toBe(1);
		expect(repo.commands).toStrictEqual(['echo demo', 'echo app', 'fail demo']);
		expect(later.errors.at(-1)).toBe('!! demo is LIVE, but `fail demo` was stopped with Ctrl-C.');
	});

	it('shows what is kept and the rollback in the plan', async () => {
		useEnvironments(
			`{ app: { ${steps}, afterDeploy: 'echo live', rollback: { run: 'vercel rollback', env: { TOKEN: 'env:UNDO' } }, rollbackHint: 'by hand' } }`,
		);
		const run = repo.context();
		expect(await main(['deploy', 'app', '--dry-run'], run)).toBe(0);
		const plan = run.output.at(-1);
		expect(plan).toContain(
			'  check the Vercel CLI sign-in: vercel whoami\n  read TOKEN for `vercel rollback` from env:UNDO\n',
		);
		expect(plan).toContain('  1. echo https://new.acme.app (keeps what it prints as URL)\n  2. echo check\n');
		expect(plan).toContain(
			'After deploy of app:\n  1. echo live\n\nIf one of those fails, roll app back:\n  1. vercel rollback\n',
		);
	});
});
