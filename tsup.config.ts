import { defineConfig } from 'tsup';

export default defineConfig({
	format: ['esm'],
	dts: { entry: ['src/index.ts', 'src/plugins.ts'] },
	target: 'node22',
	platform: 'node',
	// zod is bundled, so installing ship adds no packages; its licence is in THIRD_PARTY_NOTICES.md.
	noExternal: ['zod'],
	clean: true,
	entry: ['src/index.ts', 'src/plugins.ts', 'src/bin.ts'],
});
