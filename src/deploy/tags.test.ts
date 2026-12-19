import { deployTagMessage, deployTagName, deployTagTime, latestDeployTag, savedInTag } from './tags.js';

describe('deploy tags', () => {
	it('names and reads a tag in UTC', () => {
		const tag = deployTagName('app', new Date('2026-11-15T08:30:12.345Z'));
		expect(tag).toBe('deploy/app/2026-11-15-083012');
		expect(deployTagTime(tag)).toBe('2026-11-15 08:30 UTC');
		expect(() => deployTagTime('deploy/app/2026-11-15-0830120')).toThrow(
			new TypeError('deploy/app/2026-11-15-0830120 is not a deploy tag.'),
		);
		expect(() => deployTagTime('deploy/app/later')).toThrow('deploy/app/later is not a deploy tag.');
	});

	it("picks the newest of a site's tags and ignores others", () => {
		expect(
			latestDeployTag(
				[
					'deploy/app/2026-11-16-000000',
					'deploy/app/2026-11-15-083012',
					'deploy/demo/2026-12-01-000000',
					'deploy/app/later',
				],
				'app',
			),
		).toBe('deploy/app/2026-11-16-000000');
		expect(latestDeployTag([], 'app')).toBeNull();
	});

	it('keeps what a deploy saved in its message, one NAME: value a line, and reads it back', () => {
		const message = deployTagMessage('acme.app', { DEPLOYMENT_URL: 'https://a.vercel.app', ID: 'x: y' });
		expect(message).toBe('Deployed to acme.app\n\nDEPLOYMENT_URL: https://a.vercel.app\nID: x: y');
		expect(savedInTag(message)).toStrictEqual({ DEPLOYMENT_URL: 'https://a.vercel.app', ID: 'x: y' });
		expect(savedInTag('Deployed to a: b.app\n\nnote URL: x\n1A: x\nEMPTY: ')).toStrictEqual({});
	});
});
