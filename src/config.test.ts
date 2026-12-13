import { findSite, parseConfig, repositoryFromRemote } from './config.js';

describe('parseConfig', () => {
	it('fills in every default', () => {
		expect(parseConfig({}, 'acme/app')).toStrictEqual({
			changelog: { directory: 'changelog', maxBullets: 5 },
			mainBranch: 'main',
			media: { maxClipBytes: 5_000_000, maxFiles: 3, maxImageBytes: 1_000_000 },
			notify: { slack: null },
			releaseNote: { maxBulletLength: 100, maxBullets: 3, maxHeadlineLength: 60 },
			repository: 'acme/app',
			screenshots: { baseUrl: 'http://localhost:3000', chromiumPath: null, hosts: {}, loadingSelector: null },
			sites: {},
			skills: { folders: ['.claude/skills', '.agents/skills'] },
			watch: {},
		});
	});

	it('reads deploy phases, with env per step', () => {
		const { sites } = parseConfig(
			{
				sites: {
					app: {
						checks: 'npm test',
						confirm: 'type',
						deploy: ['vercel env pull', { env: { DATABASE_URL: 'op://Acme/Live/url' }, run: 'prisma migrate deploy' }],
						first: 'demo',
						rollback: 'vercel rollback',
						verify: ['npm run smoke'],
					},
					demo: { deploy: 'vercel deploy' },
				},
			},
			'a/b',
		);
		expect(sites['app']).toMatchObject({
			checks: [{ env: {}, run: 'npm test' }],
			confirm: 'type',
			deploy: [
				{ env: {}, run: 'vercel env pull' },
				{ env: { DATABASE_URL: 'op://Acme/Live/url' }, run: 'prisma migrate deploy' },
			],
			first: 'demo',
			rollback: 'vercel rollback',
			verify: [{ env: {}, run: 'npm run smoke' }],
		});
		expect(() => parseConfig({ sites: { app: { first: 'app' } } }, 'a/b')).toThrow('"ship.sites.app.first"');
		expect(() => parseConfig({ sites: { a: { first: 'b' }, b: { first: 'a' } } }, 'a/b')).toThrow('.first"');
		expect(() => parseConfig({ sites: { app: { confirm: 'maybe' } } }, 'a/b')).toThrow('"ship.sites.app.confirm"');
		expect(() => parseConfig({ sites: { app: { deploy: [{ env: { 'A-B': 'x' }, run: 'x' }] } } }, 'a/b')).toThrow(
			'invalid variable name',
		);
	});

	it('reads sites and overrides', () => {
		const config = parseConfig({
			changelog: { maxBullets: 3 },
			notify: { slack: { channel: '#ship', token: 'op://Acme/Slack/TOKEN' } },
			repository: 'acme/other',
			skills: { folders: ['.cursor/skills'] },
			watch: { migrations: 'prisma/migrations/*/migration.sql' },
			sites: { app: { announce: true, name: 'acme.app' }, demo: { deploy: 'npm run deploy -- demo' } },
		});
		expect(config.changelog.maxBullets).toBe(3);
		expect(config.repository).toBe('acme/other');
		expect(config.sites).toStrictEqual({
			app: {
				announce: true,
				checks: [],
				confirm: 'yes',
				deploy: [],
				first: null,
				name: 'acme.app',
				rollback: null,
				verify: [],
			},
			demo: {
				announce: false,
				checks: [],
				confirm: 'yes',
				deploy: [{ env: {}, run: 'npm run deploy -- demo' }],
				first: null,
				name: 'demo',
				rollback: null,
				verify: [],
			},
		});
		expect(config.notify.slack).toStrictEqual({ channel: '#ship', token: 'op://Acme/Slack/TOKEN' });
		expect(config.skills.folders).toStrictEqual(['.cursor/skills']);
		expect(config.watch).toStrictEqual({ migrations: 'prisma/migrations/*/migration.sql' });
		expect(parseConfig({ notify: { slack: {} } }, 'a/b').notify.slack).toStrictEqual({
			channel: '#release',
			token: 'env:SLACK_BOT_TOKEN',
		});
	});

	it('refuses what it cannot use', () => {
		expect(() => parseConfig([])).toThrow('owvy.config.ts: "ship" must be an object.');
		expect(() => parseConfig({})).toThrow(/"ship.repository" must be "owner\/name"/);
		expect(() => parseConfig({ media: { maxFiles: 0 } }, 'a/b')).toThrow(
			/"ship.media.maxFiles" must be a whole number/,
		);
		expect(() => parseConfig({ notify: { slack: { token: 'xoxb-secret' } } }, 'a/b')).toThrow(
			'"ship.notify.slack.token" must start with op://, env:, cmd:.',
		);
		expect(() => parseConfig({ sites: { app: { announce: true } } }, 'a/b')).toThrow(
			'"ship.sites.app.announce" needs "ship.notify.slack".',
		);
		expect(() => parseConfig({ slack: {} }, 'a/b')).toThrow(/"ship.slack" is now "ship.notify.slack"/);
		expect(() => parseConfig({ skills: { folders: [''] } }, 'a/b')).toThrow(/must be a list of folders/);
		expect(() => parseConfig({ sites: { 'a b': {} } }, 'a/b')).toThrow(/ship.sites "a b" may only use/);
	});
});

describe('repositoryFromRemote', () => {
	it('reads https and ssh GitHub remotes', () => {
		expect(repositoryFromRemote('https://github.com/acme/app.git')).toBe('acme/app');
		expect(repositoryFromRemote('git@github.com:acme/app.git\n')).toBe('acme/app');
		expect(repositoryFromRemote('https://gitlab.com/acme/app.git')).toBeNull();
	});
});

describe('findSite', () => {
	it('names the sites there are when one is unknown', () => {
		const config = parseConfig({ sites: { app: {}, demo: {} } }, 'a/b');
		expect(findSite(config, 'app').name).toBe('app');
		expect(() => findSite(config, 'prod')).toThrow('Unknown site "prod". Use app or demo.');
	});
});
