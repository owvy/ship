import { defineConfig } from 'tsup';

export default defineConfig({
	format: ['esm'],
	dts: { entry: 'src/index.ts' },
	target: 'node22',
	platform: 'node',
	sourcemap: true,
	clean: true,
	entry: ['src/index.ts', 'src/bin.ts'],
});
