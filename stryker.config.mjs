// Mutation testing: `npm run test:mutation`. Stryker changes the code one
// small way at a time (`<` to `<=`, `&&` to `||`, a condition to `true`, a
// string to "") and reruns the tests that cover that line. A change no test
// notices is a "survived mutant": a line the tests don't really check.
// The score only goes up: raise `break` when tests get stronger, never lower it.

const config = {
	coverageAnalysis: 'perTest',
	htmlReporter: { fileName: 'reports/mutation/index.html' },
	ignorePatterns: ['coverage', 'dist', 'reports'],
	ignoreStatic: true,
	// The entry points only re-export or start the CLI; src/test/ is what tests share.
	mutate: ['src/**/*.ts', '!src/**/*.test.ts', '!src/test/**', '!src/bin.ts', '!src/index.ts', '!src/plugins.ts'],
	reporters: ['clear-text', 'progress', 'html', 'json'],
	jsonReporter: { fileName: 'reports/mutation/mutation.json' },
	tempDirName: '.stryker-tmp',
	testRunner: 'vitest',
	thresholds: { break: 95, high: 90, low: 80 },
	timeoutMS: 20_000,
};

export default config;
