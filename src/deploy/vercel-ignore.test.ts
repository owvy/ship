import { describe, expect, it } from 'vitest';

import { missingVercelIgnores } from './vercel-ignore.js';

describe('missingVercelIgnores', () => {
	const gitignore = 'node_modules\n/.next/\n/.next-e2e/\n/public/drafts\n# note\n';

	it('lists the root entries of .gitignore that .vercelignore misses', () => {
		expect(
			missingVercelIgnores(['vercel deploy'], { gitignore, vercelignore: '/.next\n/public/drafts/\n' }),
		).toStrictEqual(['/.next-e2e']);
		expect(
			missingVercelIgnores(['vercel deploy'], { gitignore: '  /.env.local  \r\n', vercelignore: '\t/.env.local\n' }),
		).toStrictEqual([]);
		expect(missingVercelIgnores(['vercel deploy'], { gitignore: '/x  \r\n', vercelignore: '' })).toStrictEqual(['/x']);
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
