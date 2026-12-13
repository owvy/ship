import { describe, expect, it } from 'vitest';

import { missingVercelIgnores, signInChecks } from './sign-ins.js';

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

describe('missingVercelIgnores', () => {
	const gitignore = 'node_modules\n/.next/\n/.next-e2e/\n/public/drafts\n# note\n';

	it('lists the root entries of .gitignore that .vercelignore misses', () => {
		expect(
			missingVercelIgnores(['vercel deploy'], { gitignore, vercelignore: '/.next\n/public/drafts/\n' }),
		).toStrictEqual(['/.next-e2e']);
		expect(missingVercelIgnores(['npx vercel --prod'], { gitignore, vercelignore: null })).toStrictEqual([
			'/.next',
			'/.next-e2e',
			'/public/drafts',
		]);
	});

	it('says nothing when no command calls vercel or there is no .gitignore', () => {
		expect(missingVercelIgnores(['netlify deploy'], { gitignore, vercelignore: null })).toStrictEqual([]);
		expect(missingVercelIgnores(['vercel deploy'], { gitignore: null, vercelignore: null })).toStrictEqual([]);
	});
});
