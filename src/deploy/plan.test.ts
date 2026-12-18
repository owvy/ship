import { parseConfig } from '../config/config.js';
import { vaultKeys } from '../test/repo.js';
import { envChecks } from './checks.js';
import { formatDeployPlan } from './plan.js';

describe('formatDeployPlan', () => {
	it('lists the keys written before the deploy and each value read, and no undo without a rollbackHint', () => {
		const keys = vaultKeys({ DATABASE_URL: {} }, new Map());
		const target = { create: async () => {}, list: async () => [], name: 'Host', update: async () => {} };
		const { environments } = parseConfig(
			{
				environments: {
					app: {
						afterDeploy: 'npm run smoke',
						deploy: { env: { DATABASE_URL: keys.DATABASE_URL, MODE: 'live' }, run: 'npm run migrate' },
						keys: keys.app,
						syncKeysTo: target,
					},
					local: { deploy: 'echo local', keys: keys.local },
				},
			},
			'acme/app',
		);
		const chain = Object.entries(environments);
		expect(
			formatDeployPlan({
				beforeDeploy: [],
				beforeDeploySkipped: false,
				chain,
				checks: envChecks(chain),
				key: 'local',
				problems: [],
				signIns: [],
			}),
		).toBe(
			[
				'Dry run: what `deploy` would do. No command ran, no secret was read and nothing was deployed.',
				'',
				'Before anything changes:',
				...envChecks(chain).map((check) => `  ${check}`),
				'  read DATABASE_URL for `npm run migrate` from keys.DATABASE_URL of app',
				'  ask you to confirm (or pass --yes)',
				'',
				'Deploy app:',
				'  1. write its keys from vault/app to Host',
				'  2. npm run migrate',
				'  then tag the commit deploy/app/<time>',
				'',
				'Deploy local:',
				'  1. echo local',
				'  then tag the commit deploy/local/<time>',
				'',
				'After deploy of app:',
				'  1. npm run smoke',
				'',
				'Reported nowhere.',
			].join('\n'),
		);
		expect(envChecks(chain).length).toBeGreaterThan(0);
	});

	it('names what each environment reports to, and each token read once', () => {
		const prepare = async () => ({});
		const reporter = (name: string, reads?: string) => ({ name, prepare, ...(reads !== undefined && { reads }) });
		const { environments } = parseConfig(
			{
				environments: {
					demo: { deploy: 'echo demo', reportTo: [reporter('Webhook'), reporter('Slack', 'the token from env:T')] },
					local: { deploy: 'echo local' },
					production: { deploy: 'echo production', reportTo: [reporter('Slack', 'the token from env:T')] },
				},
			},
			'acme/app',
		);
		const plan = formatDeployPlan({
			beforeDeploy: [],
			beforeDeploySkipped: false,
			chain: Object.entries(environments),
			checks: [],
			key: 'production',
			problems: [],
			signIns: [],
		});
		expect(plan).toContain('Before anything changes:\n  read the token from env:T\n  ask you to confirm');
		expect(plan).toMatch(/\n\nReported to Webhook, Slack for demo\.\nReported to Slack for production\.$/u);
	});
});
