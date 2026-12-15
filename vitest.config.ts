import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		coverage: {
			// The entry points only re-export or start the CLI; `npm run test:dist` runs the built one.
			// src/test/ holds what the tests share.
			exclude: ['src/**/*.test.ts', 'src/test/**', 'src/bin.ts', 'src/index.ts', 'src/plugins.ts'],
			include: ['src/**/*.ts'],
			// Raise these as tests are added; never lower them to get a change through.
			thresholds: { branches: 95, functions: 98, lines: 98, statements: 98 },
		},
		environment: 'node',
		// Stryker's copy of the project, while a mutation run is going.
		exclude: [...configDefaults.exclude, '.stryker-tmp/**'],
		globals: true,
		restoreMocks: true,
		unstubEnvs: true,
		unstubGlobals: true,
	},
});
