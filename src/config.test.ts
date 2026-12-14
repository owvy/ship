import { describe, expect, it } from 'vitest';

import { findEnvironment, parseConfig, repositoryFromRemote } from './config.js';

describe('parseConfig', () => {
	it('fills in every default', () => {
		expect(parseConfig({}, 'acme/app')).toStrictEqual({
			changelog: { directory: 'changelog', maxBullets: 5 },
			environments: {},
			envVariables: [],
			defaultBranch: 'main',
			media: { maxClipBytes: 5_000_000, maxFiles: 3, maxImageBytes: 1_000_000 },
			notify: { slack: null },
			releaseNote: { maxBulletLength: 100, maxBullets: 3, maxHeadlineLength: 60 },
			repository: 'acme/app',
			screenshots: { baseUrl: 'http://localhost:3000', browserPath: null, waitUntilHidden: null },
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
			beforeDeploy: [],
			confirmByTyping: false,
			dependsOn: [],
			deploy: [{ env: {}, run: 'vercel deploy' }],
			disabled: null,
			envFrom: null,
			name: 'demo',
			notify: false,
			rollbackHint: null,
			envTo: null,
			url: null,
		});
		expect(environments['production']).toMatchObject({
			afterDeploy: [{ env: {}, run: 'npm run smoke' }],
			beforeDeploy: [{ env: {}, run: 'npm test' }],
			confirmByTyping: true,
			dependsOn: ['demo'],
			deploy: [
				{ env: {}, run: 'vercel env pull' },
				{ env: { DATABASE_URL: 'op://Acme/Live/url' }, run: 'prisma migrate deploy' },
			],
			disabled: 'Neon migration',
			name: 'acme.app',
			rollbackHint: 'vercel rollback',
			url: 'https://acme.app',
		});
		expect(() => parseConfig({ environments: { app: { url: 'acme.app' } } }, 'a/b')).toThrow(
			'"ship.environments.app.url" must be an http(s) address, such as https://example.com.',
		);
		expect(parseConfig({ environments: { app: { disabled: true } } }, 'a/b').environments['app']?.disabled).toBe(
			'no reason given',
		);
		expect(() => parseConfig({ environments: { app: { disabled: '' } } }, 'a/b')).toThrow(
			'"ship.environments.app.disabled" must be true, false or the reason.',
		);
	});

	it('reads overrides', () => {
		const config = parseConfig(
			{
				changelog: { maxBullets: 3 },
				notify: { slack: { channel: '#ship', token: 'op://Acme/Slack/TOKEN' } },
				screenshots: { waitUntilHidden: '.skeleton' },
				warnWhenChanged: ['prisma/migrations/*/migration.sql', 'vercel.json'],
			},
			'acme/other',
		);
		expect(config.changelog.maxBullets).toBe(3);
		expect(config.screenshots.waitUntilHidden).toBe('.skeleton');
		expect(config.notify.slack).toStrictEqual({ channel: '#ship', token: 'op://Acme/Slack/TOKEN' });
		expect(config.warnWhenChanged).toStrictEqual(['prisma/migrations/*/migration.sql', 'vercel.json']);
		expect(parseConfig({ notify: { slack: {} } }, 'a/b').notify.slack).toStrictEqual({
			channel: '#release',
			token: 'env:SLACK_BOT_TOKEN',
		});
	});

	it('refuses what it cannot use', () => {
		expect(() => parseConfig([])).toThrow('owvy.config.ts: "ship" must be an object.');
		expect(() => parseConfig({ media: { maxFiles: 0 } }, 'a/b')).toThrow(
			/"ship.media.maxFiles" must be a whole number/,
		);
		expect(() => parseConfig({ notify: { slack: { token: 'xoxb-secret' } } }, 'a/b')).toThrow(
			'"ship.notify.slack.token" must start with op://, env:, cmd:.',
		);
		expect(() => parseConfig({ environments: { app: { notify: true } } }, 'a/b')).toThrow(
			'"ship.environments.app.notify" needs "ship.notify.slack".',
		);
		expect(() => parseConfig({ warnWhenChanged: { migrations: 'prisma/migrations/**' } }, 'a/b')).toThrow(
			`"ship.warnWhenChanged" must be a list of paths, such as ['prisma/migrations/**'].`,
		);
		expect(() => parseConfig({ warnWhenChanged: [' '] }, 'a/b')).toThrow(
			'"ship.warnWhenChanged[0]" must be a non-empty string.',
		);
		expect(() => parseConfig({ environments: { 'a b': {} } }, 'a/b')).toThrow(
			'"ship.environments.a b" may only use letters, digits, "-" and "_".',
		);
		expect(() => parseConfig({ environments: { app: { dependsOn: ['app'] } } }, 'a/b')).toThrow(
			'"ship.environments.app.dependsOn" names "app"',
		);
		expect(() =>
			parseConfig({ environments: { a: { dependsOn: ['b'] }, b: { dependsOn: ['c'] }, c: {} } }, 'a/b'),
		).toThrow('"ship.environments.a.dependsOn" names "b"');
		expect(() => parseConfig({ environments: { app: { dependsOn: 'demo' } } }, 'a/b')).toThrow(
			'must be a list of environment keys',
		);
		expect(() => parseConfig({ environments: { app: { confirmByTyping: 'yes' } } }, 'a/b')).toThrow(
			'"ship.environments.app.confirmByTyping" must be true or false.',
		);
		expect(() =>
			parseConfig({ environments: { app: { deploy: [{ env: { 'A-B': 'x' }, run: 'x' }] } } }, 'a/b'),
		).toThrow('"ship.environments.app.deploy[0].env.A-B" is not a valid variable name.');
		const target = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };
		expect(() => parseConfig({ environments: { app: { envTo: target } } }, 'a/b')).toThrow(
			'"ship.environments.app.envTo" needs envFrom: the variables it gets come from there, such as envFrom: onePassword({ ... }).',
		);
		const source = { describe: () => 'vault/Live', name: 'Vault', read: async () => new Map() };
		const migrate = { env: { DATABASE_URL: 'envFrom:DATABASE_URL_UNPOOLED' }, run: 'npx drizzle-kit migrate' };
		expect(() => parseConfig({ environments: { app: { deploy: [migrate] } } }, 'a/b')).toThrow(
			'"ship.environments.app.deploy[0].env" reads from envFrom, which this environment does not set.',
		);
		expect(() => parseConfig({ environments: { app: { beforeDeploy: [migrate], envFrom: source } } }, 'a/b')).toThrow(
			'"ship.environments.app.beforeDeploy[0].env" can\'t use envFrom: beforeDeploy runs once for the whole deploy.',
		);
		expect(() =>
			parseConfig(
				{ environments: { app: { afterDeploy: [{ env: { A: 'envFrom:A-B' }, run: 'x' }], envFrom: source } } },
				'a/b',
			),
		).toThrow('"ship.environments.app.afterDeploy[0].env" names "A-B", which is not a variable name.');
		expect(() => parseConfig({ envVariables: { A: { sync: 'no' } } }, 'a/b')).toThrow(
			'"ship.envVariables.A.sync" must be true or false.',
		);
	});

	it('names every problem at once, one per line', () => {
		expect(() => parseConfig({ defaultBranch: '', media: { maxFiles: 1.5 } }, 'a/b')).toThrow(
			[
				'owvy.config.ts: "ship.defaultBranch" must be a non-empty string.',
				'owvy.config.ts: "ship.media.maxFiles" must be a whole number of at least 1.',
			].join('\n'),
		);
	});

	it('refuses a key it does not know, and names the closest one', () => {
		expect(() => parseConfig({ environments: { app: { beforDeploy: 'npm test' } } }, 'a/b')).toThrow(
			'"ship.environments.app.beforDeploy" is not an option. Did you mean "beforeDeploy"?',
		);
		expect(() => parseConfig({ slack: {} }, 'a/b')).toThrow('"ship.slack" is not an option.');
		expect(() => parseConfig({ notify: { slack: { chanel: '#x' } } }, 'a/b')).toThrow(
			'"ship.notify.slack.chanel" is not an option. Did you mean "channel"?',
		);
		expect(() => parseConfig({ environments: { app: { deploy: { cmd: 'x', run: 'x' } } } }, 'a/b')).toThrow(
			'"ship.environments.app.deploy[0].cmd" is not an option.',
		);
		expect(() => parseConfig({ environments: { app: 'npm run deploy' } }, 'a/b')).toThrow(
			'"ship.environments.app" must be an object',
		);
		for (const section of ['changelog', 'media', 'releaseNote', 'screenshots', 'notify']) {
			expect(() => parseConfig({ [section]: { typo: 1 } }, 'a/b')).toThrow(`"ship.${section}.typo" is not an option.`);
		}
	});
});

describe('repositoryFromRemote', () => {
	it('reads https and ssh GitHub remotes', () => {
		expect(repositoryFromRemote('https://github.com/acme/app.git')).toBe('acme/app');
		expect(repositoryFromRemote('git@github.com:acme/app.git\n')).toBe('acme/app');
		expect(repositoryFromRemote('https://gitlab.com/acme/app.git')).toBeNull();
	});
});

describe('findEnvironment', () => {
	it('names the environments there are when one is unknown', () => {
		const config = parseConfig({ environments: { demo: {}, production: {} } }, 'a/b');
		expect(findEnvironment(config, 'demo').name).toBe('demo');
		expect(() => findEnvironment(config, 'prod')).toThrow('Unknown environment "prod". Use demo or production.');
	});
});
