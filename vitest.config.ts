import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		coverage: {
			// The entry points only re-export or start the CLI; `npm run test:dist` runs the built one.
			exclude: ['src/**/*.test.ts', 'src/bin.ts', 'src/index.ts', 'src/plugins.ts'],
			include: ['src/**/*.ts'],
			// Raise these as tests are added; never lower them to get a change through.
			thresholds: { branches: 84, functions: 92, lines: 93, statements: 93 },
		},
		environment: 'node',
		globals: true,
		restoreMocks: true,
		unstubEnvs: true,
		unstubGlobals: true,
	},
});
