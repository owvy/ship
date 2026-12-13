import { describe, expect, it } from 'vitest';

import { howItEnded } from './deploy-steps.js';

describe('howItEnded', () => {
	it('says a command was stopped by hand or by a cancelled job, and gives other exit codes', () => {
		expect(howItEnded({ code: 130, run: 'vercel deploy' })).toBe('`vercel deploy` was stopped with Ctrl-C');
		expect(howItEnded({ code: 143, run: 'vercel deploy' })).toBe('`vercel deploy` was stopped (SIGTERM)');
		expect(howItEnded({ code: 2, run: 'npm test' })).toBe('`npm test` exited with 2');
	});
});
