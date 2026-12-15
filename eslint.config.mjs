import { owvy } from '@owvy/config/eslint';
import functional from 'eslint-plugin-functional';

const tests = ['src/**/*.test.ts', 'src/test/**'];

export default [
	...owvy({
		ignores: ['reports', '.stryker-tmp'],
		publicApi: ['src/index.ts', 'src/plugins.ts'],
		tsconfigRootDir: import.meta.dirname,
	}),
	// The package's code builds new values instead of changing old ones. Tests
	// may record calls in arrays; the rest of src may not.
	{
		files: ['src/**/*.ts'],
		ignores: tests,
		plugins: { functional },
		rules: {
			'functional/immutable-data': ['error', { ignoreClasses: true, ignoreImmediateMutation: true }],
			'functional/no-let': 'error',
			'functional/no-this-expressions': 'error',
			// tsup bundles zod and @clack/prompts into dist (noExternal), so they are devDependencies; nothing else may be.
			'import-x/no-extraneous-dependencies': [
				'error',
				{ devDependencies: false, whitelist: ['zod', '@clack/prompts'] },
			],
		},
	},
];
