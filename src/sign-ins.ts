/** A quick command that proves a CLI is signed in, and what to do when it isn't. */
export interface SignInCheck {
	readonly command: string;
	readonly fix: string;
	readonly tool: string;
}

const knownTools: readonly (SignInCheck & { readonly program: string })[] = [
	{
		command: 'vercel whoami',
		fix: 'Run `vercel login`, then deploy again.',
		tool: 'Vercel CLI',
		program: 'vercel',
	},
	{
		command: 'op vault list --format json > /dev/null',
		fix: 'Unlock the 1Password app (or run `op signin`), then deploy again.',
		tool: '1Password CLI',
		program: 'op',
	},
];

/**
 * The sign-in checks the commands need: a command that calls `vercel` gets
 * `vercel whoami`, one that calls `op` gets an `op` check. `op://` secret
 * references need none, since they are read before anything runs.
 */
export function signInChecks(commands: readonly string[]): SignInCheck[] {
	const words = new Set(commands.flatMap((command) => command.split(/[\s&();|]+/)));
	return knownTools
		.filter(({ program }) => words.has(program))
		.map(({ command, fix, tool }) => ({ command, fix, tool }));
}
