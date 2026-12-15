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

	it('counts an entry as kept out when .vercelignore has a folder that holds it', () => {
		const skills = '/.agents/skills/ship-deploy\n/.claude/skills/ship-deploy/\n';
		const missing = (vercelignore: string) =>
			missingVercelIgnores(['vercel deploy'], { gitignore: skills, vercelignore });

		expect(missing('/.agents\n/.claude/skills/\n')).toStrictEqual([]);
		expect(missing('/.claude\n')).toStrictEqual(['/.agents/skills/ship-deploy']);
		// A name that only starts the same, a folder further in, and the root itself hold none of them.
		expect(missing('/.agent\n/.claude/skills/ship\n/.claude/skills/ship-deploy/docs\n/\n')).toStrictEqual([
			'/.agents/skills/ship-deploy',
			'/.claude/skills/ship-deploy',
		]);
	});

	it('says nothing when no command calls vercel or there is no .gitignore', () => {
		expect(missingVercelIgnores(['netlify deploy'], { gitignore, vercelignore: null })).toStrictEqual([]);
		expect(missingVercelIgnores(['vercel deploy'], { gitignore: null, vercelignore: null })).toStrictEqual([]);
	});
});
