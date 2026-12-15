import { describe, expect, it } from 'vitest';

import { signInChecks } from './sign-ins.js';

describe('signInChecks', () => {
	it('checks the CLIs the commands call', () => {
		expect(signInChecks(['vercel deploy --prod']).map(({ tool }) => tool)).toStrictEqual(['Vercel CLI']);
		expect(signInChecks(['npx vercel env pull', 'op run -- npm test']).map(({ tool }) => tool)).toStrictEqual([
			'Vercel CLI',
			'1Password CLI',
		]);
		expect(signInChecks(['git push origin main:preview && vercel deploy'])).toHaveLength(1);
		expect(signInChecks(['npm run deploy', 'echo developer', 'npm run vercel:env', 'operate'])).toStrictEqual([]);
	});
});
