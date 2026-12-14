/** What a plugin may use: the repository, commands, the network and secrets. */
export interface PluginContext {
	/** Runs a program (no shell) and resolves to what it printed; rejects when it fails. */
	readonly exec: (command: string, commandArguments: readonly string[]) => Promise<string>;
	readonly fetch: typeof fetch;
	/** Reads an `op://`, `env:` or `cmd:` secret reference. */
	readonly readSecret: (reference: string) => Promise<string>;
	readonly rootDirectory: string;
}

/** One key as it applies to one environment. */
export interface EnvVariable {
	readonly key: string;
	/** Why it exists or how to handle it, for targets that keep a comment. */
	readonly note: string | null;
	/** The app can't run in this environment without it. */
	readonly required: boolean;
}

/** A variable with the value the source holds for it. */
export interface EnvValue {
	readonly value: string;
	readonly variable: EnvVariable;
}

/** How one key behaves, as written in a keys plugin such as `onePasswordKeys`. */
export interface KeyOptions {
	/** `false` keeps it out of `syncKeysTo`, for a key only deploy commands read. Default `true`. */
	readonly copy?: boolean;
	/** Why it exists or how to handle it; Vercel keeps it as the variable's comment. */
	readonly note?: string;
	/** `true` (default): every environment needs it; `false`: none does; a list: only those. */
	readonly required?: boolean | readonly string[];
	/** One value for every environment, from the source's shared place (1Password: `items.shared`). */
	readonly shared?: boolean;
}

/**
 * Where an app's keys are kept, such as a 1Password vault: the list of
 * keys and how to read their values for one environment. A plugin builds
 * one and hands it to `makeKeys`, which gives the object apps use.
 */
export interface KeySource {
	/** Where `environment`'s values come from, for messages: `op://Acme/Live`. */
	readonly describe: (environment: string) => string;
	readonly keys: Readonly<Record<string, KeyOptions>>;
	readonly name: string;
	/** Why `environment` can't be read, such as no 1Password item for it; null when it can. */
	readonly problem: (environment: string) => string | null;
	/** The values of the listed keys for `environment`; keys without a value are left out. */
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

/** Where one environment's values go, such as a Vercel environment. */
export interface EnvTarget {
	readonly create: (context: PluginContext, values: readonly EnvValue[]) => Promise<void>;
	/** Variables the host adds itself, which sync doesn't list as unknown. */
	readonly ignore?: readonly string[];
	/** What the target holds now. */
	readonly list: (context: PluginContext) => Promise<readonly RemoteVariable[]>;
	readonly name: string;
	readonly update: (
		context: PluginContext,
		values: readonly (EnvValue & { readonly id: string | null })[],
	) => Promise<void>;
}
