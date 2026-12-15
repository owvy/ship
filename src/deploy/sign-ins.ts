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

/** Every word of `commands` that could be a program they call. */
export const programsCalled = (commands: readonly string[]): ReadonlySet<string> =>
	new Set(commands.flatMap((command) => command.split(/[\s&();|]+/)));

/**
 * The sign-in checks the commands need: a command that calls `vercel` gets
 * `vercel whoami`, one that calls `op` gets an `op` check. `op://` secret
 * references need none, since they are read before anything runs.
 */
export function signInChecks(commands: readonly string[]): SignInCheck[] {
	const words = programsCalled(commands);
	return knownTools
		.filter(({ program }) => words.has(program))
		.map(({ command, fix, install, tool }) => ({ command, fix, install, tool }));
}
