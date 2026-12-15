import { defineConfig } from 'tsup';

export default defineConfig({
	format: ['esm'],
	dts: { entry: ['src/index.ts', 'src/plugins.ts'] },
	target: 'node22',
	platform: 'node',
	// zod and @clack/prompts (with what it uses) are bundled, so installing ship adds no packages;
	// their licences are in THIRD_PARTY_NOTICES.md.
	noExternal: ['zod', /^@clack\//, 'sisteransi', /^fast-string-/, 'fast-wrap-ansi'],
	clean: true,
	entry: ['src/index.ts', 'src/plugins.ts', 'src/bin.ts'],
});
