import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { onePasswordKeys } from '../plugins/one-password.js';
import { findEnvironment, loadConfig, parseConfig, pickEnvironment, repositoryFromRemote } from './config.js';

describe('parseConfig', () => {
	it('fills in every default', () => {
		expect(parseConfig({}, 'acme/app')).toStrictEqual({
			changelog: { directory: 'changelog' },
			defaultBranch: 'main',
			environments: {},
			github: null,
			notify: { slack: null },
			repository: 'acme/app',
			warnWhenChanged: [],
		});
	});

	it('reads an environment, with env per step', () => {
		const { environments } = parseConfig(
			{
				environments: {
					demo: { deploy: 'vercel deploy' },
					production: {
						url: 'https://acme.app',
						afterDeploy: ['npm run smoke'],
						beforeDeploy: 'npm test',
						confirmByTyping: true,
						dependsOn: ['demo'],
						disabled: 'Neon migration',
						deploy: ['vercel env pull', { env: { DATABASE_URL: 'op://Acme/Live/url' }, run: 'prisma migrate deploy' }],
						rollbackHint: 'vercel rollback',
					},
				},
			},
			'a/b',
		);
		expect(environments['demo']).toStrictEqual({
			afterDeploy: [],
			anyBranch: false,
			beforeDeploy: [],
			confirmByTyping: false,
			dependsOn: [],
			deploy: [{ action: null, commands: ['vercel deploy'], env: {}, run: 'vercel deploy' }],
			disabled: null,
			github: { comments: false, deployments: false },
			keys: null,
			name: 'demo',
			notify: false,
			rollbackHint: null,
			syncKeysOnDeploy: 'changed',
			syncKeysTo: null,
			url: null,
		});
		expect(environments['production']).toMatchObject({
			afterDeploy: [{ action: null, commands: ['npm run smoke'], env: {}, run: 'npm run smoke' }],
			beforeDeploy: [{ action: null, commands: ['npm test'], env: {}, run: 'npm test' }],
			confirmByTyping: true,
			dependsOn: ['demo'],
			deploy: [
				{ action: null, commands: ['vercel env pull'], env: {}, run: 'vercel env pull' },
				{
					action: null,
					commands: ['prisma migrate deploy'],
					env: { DATABASE_URL: 'op://Acme/Live/url' },
					run: 'prisma migrate deploy',
				},
			],
			disabled: 'Neon migration',
			name: 'acme.app',
			rollbackHint: 'vercel rollback',
			url: 'https://acme.app',
		});
		expect(() => parseConfig({ environments: { app: { url: 'acme.app' } } }, 'a/b')).toThrow(
			'"environments.app.url" must be an http(s) address, such as https://example.com.',
		);
		expect(parseConfig({ environments: { app: { disabled: true } } }, 'a/b').environments['app']?.disabled).toBe(
			'no reason given',
		);
		for (const disabled of ['', '  ', 3]) {
			expect(() => parseConfig({ environments: { app: { disabled } } }, 'a/b')).toThrow(
				'"environments.app.disabled" must be true, false or the reason.',
			);
		}

		expect(parseConfig({ environments: { app: { disabled: false } } }, 'a/b').environments['app']?.disabled).toBeNull();
		for (const url of ['http://localhost:3000', 'https://acme.app/path']) {
			expect(parseConfig({ environments: { app: { url } } }, 'a/b').environments['app']?.url).toBe(url);
		}

		for (const url of ['xhttps://acme.app', 'ssh://acme.app', 'https:///path', 'https:// acme.app']) {
			expect(() => parseConfig({ environments: { app: { url } } }, 'a/b')).toThrow('must be an http(s) address');
		}

		const steps = parseConfig({ environments: { app: { afterDeploy: null, deploy: 'one' } } }, 'a/b').environments[
			'app'
		];
		expect([steps?.afterDeploy, steps?.deploy]).toStrictEqual([
			[],
			[{ action: null, commands: ['one'], env: {}, run: 'one' }],
		]);
	});

	it('reads overrides', () => {
		const config = parseConfig(
			{
				changelog: { directory: 'docs/changelog' },
				notify: { slack: { channel: '#ship', token: 'op://Acme/Slack/TOKEN' } },
				warnWhenChanged: ['prisma/migrations/*/migration.sql', 'vercel.json'],
			},
			'acme/other',
		);
		expect(config.changelog.directory).toBe('docs/changelog');
		expect(config.notify.slack).toStrictEqual({ channel: '#ship', token: 'op://Acme/Slack/TOKEN' });
		expect(config.warnWhenChanged).toStrictEqual(['prisma/migrations/*/migration.sql', 'vercel.json']);
		expect(parseConfig({ notify: { slack: {} } }, 'a/b').notify.slack).toStrictEqual({
			channel: '#release',
			token: 'env:SLACK_BOT_TOKEN',
		});
	});

	it('takes a shared key as the Slack token, from any vault', () => {
		const slack = onePasswordKeys({
			vault: 'Other',
			items: [],
			keys: {},
			shared: { item: 'Slack release bot', keys: { SLACK_BOT_TOKEN: { copy: false } } },
		});
		const config = parseConfig({ notify: { slack: { token: slack.SLACK_BOT_TOKEN } } }, 'a/b');
		expect(config.notify.slack?.token).toBe(slack.SLACK_BOT_TOKEN);
	});

	it('takes a shared key as the GitHub token, and refuses one that is not shared', () => {
		const github = onePasswordKeys({
			vault: 'Other',
			items: ['Live'],
			keys: { TOKEN: {} },
			shared: { item: 'GitHub bot', keys: { GITHUB_TOKEN: { copy: false } } },
		});
		const config = parseConfig({ github: { token: github.GITHUB_TOKEN } }, 'a/b');
		expect(config.github?.token).toBe(github.GITHUB_TOKEN);
		expect(() => parseConfig({ github: { token: github.TOKEN } }, 'a/b')).toThrow(
			'"github.token" reads keys.TOKEN, which is not a shared key.',
		);
	});

	it('refuses a Slack token key that is not shared, or whose keys are wrong', () => {
		const keys = onePasswordKeys({ vault: 'Acme', items: ['Live'], keys: { TOKEN: {} } });
		expect(() => parseConfig({ notify: { slack: { token: keys.TOKEN } } }, 'a/b')).toThrow(
			'"notify.slack.token" reads keys.TOKEN, which is not a shared key. One token posts for every environment: list it in shared.keys.',
		);

		const twice = onePasswordKeys({
			vault: 'Acme',
			items: [],
			keys: { TOKEN: {} },
			shared: { item: 'Slack', keys: { TOKEN: {} } },
		});
		expect(() => parseConfig({ notify: { slack: { token: twice.TOKEN } } }, 'a/b')).toThrow(
			'"notify.slack.token" 1Password lists TOKEN both in keys and in shared.keys. Keep each key in one of them.',
		);
	});

	it('reports to GitHub every environment, or the ones github names', () => {
		const github = (source: object) => {
			const config = parseConfig({ environments: { preview: {}, production: {} }, ...source }, 'a/b');
			return [config.github, config.environments['preview']?.github, config.environments['production']?.github];
		};
		expect(github({ github: { comments: { limit: 5 } } })).toStrictEqual([
			{ comments: { limit: 5 }, deployments: true, environments: null, token: null },
			{ comments: true, deployments: true },
			{ comments: true, deployments: true },
		]);
		expect(github({ github: { environments: ['production'] } })).toStrictEqual([
			{ comments: null, deployments: true, environments: ['production'], token: null },
			{ comments: false, deployments: false },
			{ comments: false, deployments: true },
		]);
		expect(github({ github: { comments: true, deployments: false } })[2]).toStrictEqual({
			comments: true,
			deployments: false,
		});
		expect(parseConfig({ github: { comments: true } }, 'a/b').github?.comments).toStrictEqual({ limit: 50 });
	});

	it('refuses what it cannot use', () => {
		expect(() => parseConfig([])).toThrow('ship.config.ts: the config must be an object.');
		expect(() => parseConfig({ notify: { slack: { token: 'xoxb-secret' } } }, 'a/b')).toThrow(
			'"notify.slack.token" must start with op://, env:, cmd:.',
		);
		expect(() => parseConfig({ notify: { slack: { token: { key: 'SLACK_BOT_TOKEN' } } } }, 'a/b')).toThrow(
			'"notify.slack.token" must start with op://, env:, cmd:, or be a shared key, such as slack.SLACK_BOT_TOKEN.',
		);
		expect(() => parseConfig({ environments: { app: { notify: true } } }, 'a/b')).toThrow(
			'"environments.app.notify" needs "notify.slack".',
		);
		expect(() => parseConfig({ github: { deployments: false } }, 'a/b')).toThrow(
			'"github" turns nothing on: set deployments or comments.',
		);
		expect(() => parseConfig({ environments: { app: {} }, github: { environments: ['prod'] } }, 'a/b')).toThrow(
			'"github.environments" names "prod", which is not an environment.',
		);
		expect(() => parseConfig({ github: { environments: 'production' } }, 'a/b')).toThrow(
			`"github.environments" must be a list of environment keys, such as ['production'].`,
		);
		expect(() => parseConfig({ github: { comments: 'yes' } }, 'a/b')).toThrow(
			'"github.comments" must be true, false or { limit }.',
		);
		for (const limit of [0, 1.5]) {
			expect(() => parseConfig({ github: { comments: { limit } } }, 'a/b')).toThrow(
				'"github.comments.limit" must be a whole number of at least 1.',
			);
		}
		expect(() => parseConfig({ github: { token: 'ghp_secret' } }, 'a/b')).toThrow(
			'"github.token" must start with op://, env:, cmd:.',
		);
		expect(() => parseConfig({ github: { token: { key: 'GITHUB_TOKEN' } } }, 'a/b')).toThrow(
			'"github.token" must start with op://, env:, cmd:, or be a shared key, such as github.GITHUB_TOKEN.',
		);
		expect(() => parseConfig({ warnWhenChanged: { migrations: 'prisma/migrations/**' } }, 'a/b')).toThrow(
			`"warnWhenChanged" must be a list of paths, such as ['prisma/migrations/**'].`,
		);
		expect(() => parseConfig({ warnWhenChanged: [' '] }, 'a/b')).toThrow(
			'"warnWhenChanged[0]" must be a non-empty string.',
		);
		expect(() => parseConfig({ environments: { 'a b': {} } }, 'a/b')).toThrow(
			'"environments.a b" may only use letters, digits, "-" and "_".',
		);
		expect(() => parseConfig({ environments: { app: { dependsOn: ['app'] } } }, 'a/b')).toThrow(
			'"environments.app.dependsOn" names "app"',
		);
		expect(() =>
			parseConfig({ environments: { a: { dependsOn: ['b'] }, b: { dependsOn: ['c'] }, c: {} } }, 'a/b'),
		).toThrow('"environments.a.dependsOn" names "b"');
		expect(() => parseConfig({ environments: { app: { dependsOn: ['demo'] } } }, 'a/b')).toThrow(
			'"environments.app.dependsOn" names "demo", which must be another environment that depends on nothing.',
		);
		expect(() => parseConfig({ environments: { app: { dependsOn: 'demo' } } }, 'a/b')).toThrow(
			'must be a list of environment keys',
		);
		expect(() => parseConfig({ environments: { app: { confirmByTyping: 'yes' } } }, 'a/b')).toThrow(
			'"environments.app.confirmByTyping" must be true or false.',
		);
		expect(() =>
			parseConfig({ environments: { app: { deploy: [{ env: { 'A-B': 'x' }, run: 'x' }] } } }, 'a/b'),
		).toThrow('"environments.app.deploy[0].env.A-B" is not a valid variable name.');
	});

	it('reads keys, checks their options once, and checks every step that reads one', () => {
		const keys = onePasswordKeys({
			items: ['Preview', 'Live'],
			keys: {
				ADMIN_IDS: { required: false },
				DATABASE_URL: { note: 'Pooled' },
				DATABASE_URL_UNPOOLED: { copy: false },
				STRIPE_KEY: { required: ['Live'] },
			},
			shared: { item: 'Global', keys: { RESEND_API_KEY: {} } },
			vault: 'Acme',
		});
		const target = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };
		const migrate = { env: { DATABASE_URL: keys.DATABASE_URL_UNPOOLED }, run: 'npx drizzle-kit migrate' };
		const { environments } = parseConfig(
			{
				environments: {
					preview: { deploy: [migrate], keys: keys.Preview, syncKeysTo: target },
					production: { afterDeploy: [migrate], deploy: 'x', keys: keys.Live },
				},
			},
			'a/b',
		);
		expect(environments['preview']?.keys?.keys).toStrictEqual([
			{ copy: true, key: 'ADMIN_IDS', note: null, required: false },
			{ copy: true, key: 'DATABASE_URL', note: 'Pooled', required: true },
			{ copy: false, key: 'DATABASE_URL_UNPOOLED', note: null, required: true },
			{ copy: true, key: 'STRIPE_KEY', note: null, required: ['Live'] },
			{ copy: true, key: 'RESEND_API_KEY', note: null, required: true },
		]);
		expect(environments['preview']?.keys?.place).toBe('Preview');
		expect(environments['production']?.keys?.place).toBe('Live');
		expect(environments['production']?.keys?.keys).toBe(environments['preview']?.keys?.keys);
		expect(environments['preview']?.syncKeysTo).toBe(target);
		expect(environments['preview']?.deploy[0]?.env['DATABASE_URL']).toBe(keys.DATABASE_URL_UNPOOLED);
	});

	it('names what is wrong with keys', () => {
		const items = ['Live'] as const;
		const keys = onePasswordKeys({ items, keys: { A: {} }, vault: 'Acme' });
		// Options a config written in plain JavaScript could have.
		const typo: object = { requird: true };
		const notAList: object = { required: 'yes' };
		const target = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };
		const problem =
			(environments: Record<string, unknown>): (() => unknown) =>
			() =>
				parseConfig({ environments }, 'a/b');
		const withKey = (options: object): unknown => onePasswordKeys({ items, keys: { A: options }, vault: 'Acme' }).Live;
		expect(problem({ app: { syncKeysTo: target } })).toThrow(
			'"environments.app.syncKeysTo" needs keys: what it copies comes from there, such as keys: keys.Live.',
		);
		expect(problem({ app: { keys } })).toThrow(
			'"environments.app.keys" must be the keys of one place, such as keys.Live.',
		);
		const twice = onePasswordKeys({
			items,
			keys: { A: {} },
			shared: { item: 'Global', keys: { A: {} } },
			vault: 'Acme',
		});
		expect(problem({ app: { keys: twice.Live } })).toThrow(
			'"environments.app.keys" 1Password lists A both in keys and in shared.keys.',
		);
		expect(problem({ app: { keys: withKey(typo) } })).toThrow(
			'"environments.app.keys.A.requird" is not an option. Did you mean "required"?',
		);
		expect(problem({ app: { keys: onePasswordKeys({ items, keys: { 'A-B': {} }, vault: 'Acme' }).Live } })).toThrow(
			'"environments.app.keys.A-B" is not a valid variable name.',
		);
		expect(problem({ app: { keys: withKey({ required: ['Prod'] }) } })).toThrow(
			'"environments.app.keys.A.required" names "Prod", which is not one of Live.',
		);
		expect(problem({ app: { keys: withKey(notAList) } })).toThrow(
			'"environments.app.keys.A.required" must be true, false or a list of places, such as [\'Live\'].',
		);

		const migrate = { env: { DATABASE_URL: keys.A }, run: 'npx drizzle-kit migrate' };
		expect(problem({ app: { deploy: [migrate] } })).toThrow(
			'"environments.app.deploy[0].env" reads keys.A, but this environment has no keys.',
		);
		expect(problem({ app: { beforeDeploy: [migrate] } })).toThrow(
			'"environments.app.beforeDeploy[0].env" reads keys.A, but this environment has no keys.',
		);
		expect(problem({ app: { beforeDeploy: [migrate], keys: keys.Live } })).not.toThrow();
		const otherKeys = onePasswordKeys({ items, keys: { A: {} }, vault: 'Other' });
		expect(problem({ app: { afterDeploy: [migrate], keys: otherKeys.Live } })).toThrow(
			'"environments.app.afterDeploy[0].env" reads keys.A from other keys than this environment\'s.',
		);
		// Each keys source is checked, also when another environment's is fine.
		const wrongPlace: object = { required: ['Prod'] };
		const broken = onePasswordKeys({ items, keys: { A: wrongPlace }, vault: 'Other' });
		expect(problem({ a: { keys: keys.Live }, b: { keys: broken.Live } })).toThrow(
			'"environments.b.keys.A.required" names "Prod", which is not one of Live.',
		);
		expect(problem({ app: { deploy: [{ env: { A: 'plain' }, run: 'x' }] } })).not.toThrow();
		expect(
			problem({ app: { beforeDeploy: { env: { A: keys.A }, name: 'check', run: async () => {} }, keys: keys.Live } }),
		).not.toThrow();
		expect(problem({ app: { deploy: { env: { A: keys.A }, name: 'check', run: async () => {} } } })).toThrow(
			'"environments.app.deploy[0].env" reads keys.A, but this environment has no keys.',
		);
		expect(problem({ app: { deploy: [{ env: { A: 3 }, run: 'x' }] } })).toThrow(
			'"environments.app.deploy[0].env.A" must be text, a secret reference or a key, such as keys.DATABASE_URL.',
		);
	});

	it('takes code with a name as a step, and only then a name', () => {
		const code = async (): Promise<void> => {};
		const deploy = (step: unknown) =>
			parseConfig({ environments: { app: { deploy: step } } }, 'a/b').environments['app']?.deploy;
		expect(
			deploy([{ name: 'Check', run: code }, 'echo after', { commands: ['vercel deploy'], name: 'Ship', run: code }]),
		).toStrictEqual([
			{ action: code, commands: [], env: {}, run: 'Check' },
			{ action: null, commands: ['echo after'], env: {}, run: 'echo after' },
			{ action: code, commands: ['vercel deploy'], env: {}, run: 'Ship' },
		]);
		const cases: [unknown, string][] = [
			[{ run: code }, '"environments.app.deploy[0].name" is needed when run is code, to show the step.'],
			[{ name: 'Tests', run: 'npm test' }, '"environments.app.deploy[0].name" is only for a step whose run is code.'],
			[{ name: '', run: code }, '"environments.app.deploy[0].name" must be a non-empty string.'],
			[
				{ commands: ['vercel deploy'], run: 'npm test' },
				'"environments.app.deploy[0].commands" is only for a step whose run is code.',
			],
			[
				{ commands: 'vercel deploy', name: 'Ship', run: code },
				'"environments.app.deploy[0].commands" must be a list of shell commands.',
			],
			[{ run: 3 }, '"environments.app.deploy[0].run" must be a command or an async function.'],
		];
		for (const [step, message] of cases) {
			expect(() => deploy(step)).toThrow(message);
		}
	});

	it('names every problem at once, one per line', () => {
		expect(() => parseConfig({ changelog: { directory: '' }, defaultBranch: '' }, 'a/b')).toThrow(
			[
				'ship.config.ts: "changelog.directory" must be a non-empty string.',
				'ship.config.ts: "defaultBranch" must be a non-empty string.',
			].join('\n'),
		);
	});

	it('refuses a key it does not know, and names the closest one', () => {
		expect(() => parseConfig({ environments: { app: { beforDeploy: 'npm test' } } }, 'a/b')).toThrow(
			'"environments.app.beforDeploy" is not an option. Did you mean "beforeDeploy"?',
		);
		expect(() => parseConfig({ slack: {} }, 'a/b')).toThrow('"slack" is not an option.');
		expect(() => parseConfig({ notify: { slack: { chanel: '#x' } } }, 'a/b')).toThrow(
			'"notify.slack.chanel" is not an option. Did you mean "channel"?',
		);
		expect(() => parseConfig({ environments: { app: { deploy: { cmd: 'x', run: 'x' } } } }, 'a/b')).toThrow(
			'"environments.app.deploy[0].cmd" is not an option.',
		);
		expect(() => parseConfig({ environments: { app: 'npm run deploy' } }, 'a/b')).toThrow(
			'"environments.app" must be an object',
		);
		for (const section of ['changelog', 'notify']) {
			expect(() => parseConfig({ [section]: { typo: 1 } }, 'a/b')).toThrow(`"${section}.typo" is not an option.`);
		}
		// Options earlier versions had are plain unknown options now.
		expect(() => parseConfig({ screenshots: {} }, 'a/b')).toThrow('"screenshots" is not an option.');
	});
});

describe('loadConfig', () => {
	const noOrigin = async (): Promise<string> => {
		throw new Error('no origin remote');
	};

	it('reads ship.config.mjs, and the repository from origin', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-config-'));
		writeFileSync(path.join(root, 'ship.config.mjs'), "export default { defaultBranch: 'trunk' };\n");
		const origin = async (): Promise<string> => 'https://github.com/acme/app.git';
		const config = await loadConfig(root, { env: { GITHUB_REPOSITORY: 'other/repo' }, originUrl: origin });
		expect(config.defaultBranch).toBe('trunk');
		expect(config.repository).toBe('acme/app');
	});

	it('uses every default with no file, and GITHUB_REPOSITORY without an origin', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-config-'));
		const config = await loadConfig(root, { env: { GITHUB_REPOSITORY: 'acme/ci' }, originUrl: noOrigin });
		expect(config.repository).toBe('acme/ci');
		expect((await loadConfig(root, { env: {}, originUrl: noOrigin })).repository).toBe('unknown/repository');
		const empty = await loadConfig(root, { env: { GITHUB_REPOSITORY: '' }, originUrl: noOrigin });
		expect(empty.repository).toBe('unknown/repository');
		const elsewhere = async (): Promise<string> => 'https://gitlab.com/acme/app.git';
		expect((await loadConfig(root, { env: { GITHUB_REPOSITORY: 'acme/ci' }, originUrl: elsewhere })).repository).toBe(
			'acme/ci',
		);
	});

	it('says what is wrong with a file that does not load or export a config', async () => {
		const root = mkdtempSync(path.join(tmpdir(), 'owvy-config-'));
		writeFileSync(path.join(root, 'ship.config.mjs'), 'export const x = 1;\n');
		await expect(loadConfig(root, { env: {}, originUrl: noOrigin })).rejects.toThrow(
			'ship.config.mjs must `export default defineConfig({ ... })`.',
		);
		// Another folder: Node keeps the first import of a file.
		const broken = mkdtempSync(path.join(tmpdir(), 'owvy-config-'));
		writeFileSync(path.join(broken, 'ship.config.mjs'), 'export default {\n');
		await expect(loadConfig(broken, { env: {}, originUrl: noOrigin })).rejects.toThrow(
			/^Could not load ship\.config\.mjs: /,
		);
	});
});

describe('repositoryFromRemote', () => {
	it('reads https and ssh GitHub remotes', () => {
		expect(repositoryFromRemote('https://github.com/acme/app.git')).toBe('acme/app');
		expect(repositoryFromRemote('git@github.com:acme/app.git\n')).toBe('acme/app');
		expect(repositoryFromRemote('https://gitlab.com/acme/app.git')).toBeNull();
		expect(repositoryFromRemote('https://github.com/acme/app')).toBe('acme/app');
		expect(repositoryFromRemote('https://github.com/acme/app/')).toBe('acme/app');
		expect(repositoryFromRemote('ssh://git@github.com/acme/my.app.git')).toBe('acme/my.app');
		expect(repositoryFromRemote('https://github.com/acme/app/pulls')).toBeNull();
		expect(repositoryFromRemote('https://github.com/acme')).toBeNull();
		expect(repositoryFromRemote('')).toBeNull();
	});
});

describe('findEnvironment', () => {
	it('names the environments there are when one is unknown', () => {
		const config = parseConfig({ environments: { demo: {}, production: {} } }, 'a/b');
		expect(findEnvironment(config, 'demo').name).toBe('demo');
		expect(() => findEnvironment(config, 'prod')).toThrow('Unknown environment "prod". Use demo or production.');
		expect(() => findEnvironment(parseConfig({}, 'a/b'), 'demo')).toThrow(/^No environments in ship\.config\.ts/);
	});
});

describe('pickEnvironment', () => {
	it('takes the one named, or the only one there is', () => {
		const two = parseConfig({ environments: { demo: {}, production: {} } }, 'a/b');
		expect(pickEnvironment(two, ['production']).key).toBe('production');
		expect(() => pickEnvironment(two, [])).toThrow('Name the environment: demo or production.');
		const one = parseConfig({ environments: { app: { url: 'https://app.test' } } }, 'a/b');
		expect(pickEnvironment(one, [])).toStrictEqual({ key: 'app', site: one.environments['app'] });
		expect(pickEnvironment(one, ['app']).key).toBe('app');
		expect(() => pickEnvironment(one, ['other'])).toThrow('Unknown environment "other". Use app.');
		expect(() => pickEnvironment(parseConfig({}, 'a/b'), [])).toThrow(/^No environments in ship\.config\.ts/);
	});
});
