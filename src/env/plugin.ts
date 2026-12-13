/** What a plugin may use: the repository, commands, the network and secrets. */
export interface PluginContext {
	/** Runs a program (no shell) and resolves to what it printed; rejects when it fails. */
	readonly exec: (command: string, commandArguments: readonly string[]) => Promise<string>;
	readonly fetch: typeof fetch;
	/** Reads an `op://`, `env:` or `cmd:` secret reference. */
	readonly readSecret: (reference: string) => Promise<string>;
	readonly rootDirectory: string;
}

/** One variable as it applies to one environment. */
export interface EnvVariable {
	readonly key: string;
	/** Why it exists or how to handle it, for targets that keep a comment. */
	readonly note: string | null;
	/** The app can't run in this environment without it. */
	readonly required: boolean;
	/** False for values that may be shown, such as public keys; targets hide secrets. */
	readonly secret: boolean;
}

/** A variable with the value the source holds for it. */
export interface EnvValue {
	readonly value: string;
	readonly variable: EnvVariable;
}

/** Where values are kept, such as a password manager or `.env` files. */
export interface EnvSource {
	/** Where `environment`'s values come from, for messages: `op://Acme/Live`. */
	readonly describe: (environment: string) => string;
	readonly name: string;
	/** Every value the source holds for `environment`, by variable name; empty ones left out. */
	readonly read: (context: PluginContext, environment: string) => Promise<ReadonlyMap<string, string>>;
}

/** A variable as a target holds it. */
export interface RemoteVariable {
	/** The target's id for it, passed back to `update`. */
	readonly id: string | null;
	readonly key: string;
	/** Why it is left alone, or null when sync may update it. */
	readonly lockedBecause: string | null;
}

/** Where values go, such as a hosting provider. */
export interface EnvTarget {
	readonly create: (context: PluginContext, environment: string, values: readonly EnvValue[]) => Promise<void>;
	/** What the target holds for `environment` now. */
	/** Variables the host adds itself, which sync doesn't list as unknown. */
	readonly ignore?: readonly string[];
	readonly list: (context: PluginContext, environment: string) => Promise<readonly RemoteVariable[]>;
	readonly name: string;
	readonly update: (
		context: PluginContext,
		environment: string,
		values: readonly (EnvValue & { readonly id: string | null })[],
	) => Promise<void>;
}
