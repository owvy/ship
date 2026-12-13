import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// `npx skills sync` finds a package's skills at skills/<name>/SKILL.md and
// needs a name matching the folder and a description in the front matter.
const skillsFolder = new URL('../skills/', import.meta.url);
const names = readdirSync(skillsFolder);

describe('the agent skills this package ships', () => {
	it('include the three skills of the release process', () => {
		expect(names.toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
			'release-notes',
			'release-screenshots',
			'ship-deploy',
		]);
	});

	it.each(names)('%s sits where `skills sync` looks, named after its folder', (name) => {
		const text = readFileSync(new URL(`${name}/SKILL.md`, skillsFolder), 'utf8');
		const frontMatter = /^---\n(?<body>[\s\S]*?)\n---\n/.exec(text)?.groups?.['body'] ?? '';
		expect(frontMatter).toMatch(new RegExp(`^name: ${name}$`, 'm'));
		expect(frontMatter).toMatch(/^description: \S/m);
	});
});
