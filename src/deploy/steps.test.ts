import { describe, expect, it } from 'vitest';

import type { Step } from '../config/config.js';

import { vaultKeys } from '../test/repo.js';
import { howItEnded, readySteps, shownStep, uniqueSteps } from './steps.js';

describe('howItEnded', () => {
	it('says a command was stopped by hand or by a cancelled job, and gives other exit codes', () => {
		expect(howItEnded({ code: 130, run: 'vercel deploy' })).toBe('`vercel deploy` was stopped with Ctrl-C');
		expect(howItEnded({ code: 143, run: 'vercel deploy' })).toBe('`vercel deploy` was stopped (SIGTERM)');
		expect(howItEnded({ code: 2, run: 'npm test' })).toBe('`npm test` exited with 2');
		expect(howItEnded({ code: null, run: 'prisma: check' })).toBe('`prisma: check` failed');
	});
});

describe('steps', () => {
	it('keeps each command with its env once, in order', () => {
		const check = { code: null, env: {}, run: 'npm test' };
		const steps = (environment: string, ...list: Step[]) =>
			list.map((step) => ({ environment, site: `${environment}.site`, step }));
		expect(
			uniqueSteps([
				...steps('demo', check, { code: null, env: { CI: '1' }, run: 'npm test' }),
				...steps('app', { ...check }, { code: null, env: {}, run: 'npm run lint' }),
			]),
		).toStrictEqual([
			...steps('demo', check, { code: null, env: { CI: '1' }, run: 'npm test' }),
			...steps('app', { code: null, env: {}, run: 'npm run lint' }),
		]);
	});

	it('keeps code once when it is the same code, and apart when only the name is', () => {
		const code = async () => {};
		const steps = [
			{ environment: 'demo', site: 'demo.site', step: { code, env: {}, run: 'check' } },
			{ environment: 'app', site: 'app.site', step: { code, env: {}, run: 'check' } },
			{ environment: 'app', site: 'app.site', step: { code: async () => {}, env: {}, run: 'check' } },
			{ environment: 'app', site: 'app.site', step: { code: null, env: {}, run: 'check' } },
		];
		expect(uniqueSteps(steps)).toStrictEqual([steps[0], steps[2], steps[3]]);
	});

	it('keeps a step that reads keys once for each environment', () => {
		const { DATABASE_URL } = vaultKeys({ DATABASE_URL: {} }, new Map());
		const migrateCheck = { code: null, env: { DATABASE_URL }, run: 'npm run db:check' };
		const both = [
			{ environment: 'demo', site: 'demo.site', step: migrateCheck },
			{ environment: 'demo', site: 'demo.site', step: { ...migrateCheck } },
			{ environment: 'app', site: 'app.site', step: migrateCheck },
		];
		expect(uniqueSteps(both).map(({ environment }) => environment)).toStrictEqual(['demo', 'app']);
	});

	it('shows the site beside a step that reads its keys', () => {
		const { DATABASE_URL } = vaultKeys({ DATABASE_URL: {} }, new Map());
		const shown = (env: Step['env']) =>
			shownStep({ environment: 'demo', site: 'demo.site', step: { code: null, env, run: 'check' } });
		expect([shown({ DATABASE_URL }), shown({ CI: '1', DATABASE_URL }), shown({ CI: '1' }), shown({})]).toStrictEqual([
			'check (for demo.site)',
			'check (for demo.site)',
			'check',
			'check',
		]);
	});

	it('reads every value before a step runs, and names the one that could not be read', async () => {
		const readers = {
			key: () => 'from keys',
			secret: async (reference: string) => {
				if (reference === 'env:MISSING') {
					throw new Error('MISSING is not set.');
				}

				return `read ${reference}`;
			},
		};
		const code = async () => {};
		await expect(
			readySteps(
				[
					{ code: null, env: { A: 'plain', B: 'env:B' }, run: 'deploy' },
					{ code, env: {}, run: 'check' },
				],
				readers,
			),
		).resolves.toStrictEqual([
			{ code: null, env: { A: 'plain', B: 'read env:B' }, run: 'deploy' },
			{ code, env: {}, run: 'check' },
		]);
		const missing = readySteps([{ code: null, env: { TOKEN: 'env:MISSING' }, run: 'deploy' }], readers);
		await expect(missing).rejects.toThrow('Stopped before anything changed: TOKEN for `deploy`: MISSING is not set.');
		await expect(missing).rejects.toHaveProperty('cause', new Error('MISSING is not set.'));
	});
});
