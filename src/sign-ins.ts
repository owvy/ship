/** A quick command that proves a CLI is signed in, and what to do when it isn't. */
export interface SignInCheck {
	readonly command: string;
	readonly fix: string;
	/** How to install the CLI, for when the shell can't find it. */
	readonly install: string;
	readonly tool: string;
}

const knownTools: readonly (SignInCheck & { readonly program: string })[] = [
	{
		command: 'vercel whoami',
		fix: 'Run `vercel login`, then deploy again.',
		install: 'npm install -g vercel',
		tool: 'Vercel CLI',
		program: 'vercel',
	},
	{
		command: 'op vault list --format json > /dev/null',
		fix: 'Unlock the 1Password app (or run `op signin`), then deploy again.',
		install: 'brew install 1password-cli',
		tool: '1Password CLI',
		program: 'op',
	},
];

/**
 * The sign-in checks the commands need: a command that calls `vercel` gets
 * `vercel whoami`, one that calls `op` gets an `op` check. `op://` secret
 * references need none, since they are read before anything runs.
 */
const programsCalled = (commands: readonly string[]): ReadonlySet<string> =>
	new Set(commands.flatMap((command) => command.split(/[\s&();|]+/)));

export function signInChecks(commands: readonly string[]): SignInCheck[] {
	const words = programsCalled(commands);
	return knownTools
		.filter(({ program }) => words.has(program))
		.map(({ command, fix, install, tool }) => ({ command, fix, install, tool }));
}

const rootEntries = (ignoreFile: string): string[] =>
	ignoreFile
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.startsWith('/'))
		.map((line) => (line.endsWith('/') ? line.slice(0, -1) : line));

/**
 * `vercel deploy` uploads the folder as it is on disk and doesn't read
 * `.gitignore`, so a local-only folder (an e2e build, drafts) gets uploaded
 * unless `.vercelignore` keeps it out too. The root entries (`/name`) of
 * `.gitignore` that `.vercelignore` misses, when a command calls `vercel`;
 * otherwise none.
 */
export function missingVercelIgnores(
	commands: readonly string[],
	files: { readonly gitignore: string | null; readonly vercelignore: string | null },
): string[] {
	if (!programsCalled(commands).has('vercel') || files.gitignore === null) {
		return [];
	}

	const kept = new Set(rootEntries(files.vercelignore ?? ''));
	return rootEntries(files.gitignore).filter((entry) => !kept.has(entry));
}
