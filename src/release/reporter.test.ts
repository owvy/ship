import { isReporter, postsReleases } from './reporter.js';

describe('isReporter', () => {
	it('takes an object with a name and a prepare function, and nothing else', () => {
		const prepare = async () => ({});
		expect(isReporter({ name: 'Webhook', prepare })).toBe(true);
		for (const value of [
			null,
			'slack',
			{ name: 'Webhook' },
			{ prepare },
			{ name: 1, prepare },
			{ name: 'Webhook', prepare: 'x' },
		]) {
			expect(isReporter(value)).toBe(false);
		}
	});

	it('says which reporters post releases: those with a preview', () => {
		const prepare = async () => ({});
		expect(postsReleases({ name: 'Slack', prepare, preview: () => '' })).toBe(true);
		expect(postsReleases({ name: 'GitHub', prepare })).toBe(false);
	});
});
