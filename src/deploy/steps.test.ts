import { describe, expect, it } from 'vitest';

import { howItEnded, readySteps, uniqueSteps } from './steps.js';

describe('howItEnded', () => {
	it('says a command was stopped by hand or by a cancelled job, and gives other exit codes', () => {
		expect(howItEnded({ code: 130, run: 'vercel deploy' })).toBe('`vercel deploy` was stopped with Ctrl-C');
		expect(howItEnded({ code: 143, run: 'vercel deploy' })).toBe('`vercel deploy` was stopped (SIGTERM)');
		expect(howItEnded({ code: 2, run: 'npm test' })).toBe('`npm test` exited with 2');
	});
});

describe('steps', () => {
	it('keeps each command with its env once, in order', () => {
		const check = { env: {}, run: 'npm test' };
		expect(
			uniqueSteps([check, { env: { CI: '1' }, run: 'npm test' }, { ...check }, { env: {}, run: 'npm run lint' }]),
		).toStrictEqual([check, { env: { CI: '1' }, run: 'npm test' }, { env: {}, run: 'npm run lint' }]);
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
		await expect(readySteps([{ env: { A: 'plain', B: 'env:B' }, run: 'deploy' }], readers)).resolves.toStrictEqual([
			{ env: { A: 'plain', B: 'read env:B' }, run: 'deploy' },
		]);
		const missing = readySteps([{ env: { TOKEN: 'env:MISSING' }, run: 'deploy' }], readers);
		await expect(missing).rejects.toThrow('Stopped before anything changed: TOKEN for `deploy`: MISSING is not set.');
		await expect(missing).rejects.toHaveProperty('cause', new Error('MISSING is not set.'));
	});
});
