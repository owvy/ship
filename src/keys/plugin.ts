/** What a plugin may use: the repository, commands, the network, environment variables and secrets. */
export interface PluginContext {
	/** The environment variables ship runs with, such as `VERCEL_TOKEN`. Read them here, not from `process.env`. */
	readonly env: Readonly<Record<string, string | undefined>>;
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

/** How one key behaves, as written in a keys plugin such as `onePasswordKeys`; `Place` names its places, such as 1Password items. */
export interface KeyOptions<Place extends string = string> {
	/** `false` keeps it out of `syncKeysTo`, for a key only deploy commands read. Default `true`. */
	readonly copy?: boolean;
	/** Why it exists or how to handle it; Vercel keeps it as the variable's comment. */
	readonly note?: string;
	/** `true` (default): every place needs a value; `false`: none does; a list, such as `['Live']`: only those. */
	readonly required?: boolean | readonly Place[];
}

/**
 * Where an app's keys are kept, such as a 1Password vault: the keys, the
 * places that hold a value for each (1Password items, sets of `.env`
 * files), and how to read one place. A plugin builds one and hands it to
 * `makeKeys`, which gives the object apps use.
 */
export interface KeySource {
	/** A place, for messages: `op://Acme/Live`. */
	readonly describe: (place: string) => string;
	readonly keys: Readonly<Record<string, KeyOptions>>;
	readonly name: string;
	/** The places an environment can read, such as `['Preview', 'Live']`. */
	readonly places: readonly string[];
	/**
	 * When each key's value at `place` last changed, at the latest, such as
	 * when the 1Password item holding it was last edited. `deploy` doesn't
	 * write a key again when its target got it after that. Keys left out (or
	 * a source without `editedAt`) are written on every deploy.
	 */
	readonly editedAt?: (context: PluginContext, place: string) => Promise<ReadonlyMap<string, Date>>;
	/** What is wrong with the source as written, or null. */
	readonly problem: () => string | null;
	/** The values of the listed keys at `place`; keys without a value are left out. */
	readonly read: (context: PluginContext, place: string) => Promise<ReadonlyMap<string, string>>;
	/**
	 * Keys with one value for every environment, and the place that holds
	 * them (such as the 1Password item `Global`); `read` of that place gives
	 * their values. Only these can be the Slack token. Left out: none.
	 */
	readonly shared?: { readonly keys: readonly string[]; readonly place: string } | null;
}

/** A variable as a target holds it. */
export interface RemoteVariable {
	/** The target's id for it, passed back to `update`. */
	readonly id: string | null;
	readonly key: string;
	/** Why it is left alone, or null when sync may update it. */
	readonly lockedBecause: string | null;
	/** When the target last got its value. Left out or null: `deploy` writes it every time. */
	readonly writtenAt?: Date | null;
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
