import { ConfigError, configFileName, isObject, type Json, optionalText, section, text } from './config-values.js';

/** One shell command of a deploy, with the environment variables it gets. */
export interface Step {
	/**
	 * Extra environment variables for this command only. A value starting
	 * with `op://`, `env:` or `cmd:` is a secret reference, read before
	 * anything changes and never printed.
	 */
	readonly env: Readonly<Record<string, string>>;
	/** The shell command, run at the repository root. */
	readonly run: string;
}

/** A step as written in `owvy.config.ts`: a command, or a command with its environment. */
export type StepOption = string | { readonly env?: Readonly<Record<string, string>>; readonly run: string };

/** One place an app deploys to, keyed by the name used on the command line. */
export interface Site {
	/** Whether a deploy of this site posts to Slack. */
	readonly announce: boolean;
	/** Commands that must pass before anything changes, such as the full test suite. */
	readonly checks: readonly Step[];
	/** `yes` asks yes or no; `type` makes the person type the site's key, for production. */
	readonly confirm: 'type' | 'yes';
	/** The commands that ship this site, in order. Empty when the site is deployed some other way. */
	readonly deploy: readonly Step[];
	/** Another site shipped first with the same commit (such as a demo before production), or null. */
	readonly first: string | null;
	/** How people know it, such as `karamelo.app`. */
	readonly name: string;
	/** How to undo a deploy, shown when `verify` fails, such as `vercel rollback`. */
	readonly rollback: string | null;
	/** Commands that check the live site after the deploy, such as read-only smoke tests. */
	readonly verify: readonly Step[];
}

/** A site as written in `owvy.config.ts`; every key but `name` is optional. */
export interface SiteOptions {
	readonly announce?: boolean;
	readonly checks?: StepOption | readonly StepOption[];
	readonly confirm?: 'type' | 'yes';
	readonly deploy?: StepOption | readonly StepOption[] | null;
	readonly first?: string;
	readonly name?: string;
	readonly rollback?: string;
	readonly verify?: StepOption | readonly StepOption[];
}

function readStep(value: unknown, where: string): Step {
	if (typeof value === 'string' && value.trim() !== '') {
		return { env: {}, run: value };
	}

	if (!isObject(value)) {
		throw new ConfigError(`${configFileName}: "ship.${where}" must be a command or { run, env }.`);
	}

	const env: Record<string, string> = {};
	const variables = Object.entries(section(value, 'env'));
	for (const [name, variable] of variables) {
		if (!/^[a-z_]\w*$/i.test(name)) {
			throw new ConfigError(`${configFileName}: "ship.${where}.env" has an invalid variable name "${name}".`);
		}

		env[name] = text({ variable }, 'variable', `${where}.env.${name}`, '');
	}

	return { env, run: text(value, 'run', `${where}.run`, '') };
}

function readSteps(site: Json, key: string, where: string): Step[] {
	const value = site[key] ?? [];
	const list: readonly unknown[] = Array.isArray(value) ? value : [value];
	return list.map((step, index) => readStep(step, `${where}.${key}[${index}]`));
}

function readSite(key: string, site: Json): Site {
	const where = `sites.${key}`;
	const announce = site['announce'] ?? false;
	if (typeof announce !== 'boolean') {
		throw new ConfigError(`${configFileName}: "ship.${where}.announce" must be true or false.`);
	}

	const confirm = site['confirm'] ?? 'yes';
	if (confirm !== 'yes' && confirm !== 'type') {
		throw new ConfigError(`${configFileName}: "ship.${where}.confirm" must be "yes" or "type".`);
	}

	return {
		announce,
		checks: readSteps(site, 'checks', where),
		confirm,
		deploy: site['deploy'] === null ? [] : readSteps(site, 'deploy', where),
		first: optionalText(site, 'first', `${where}.first`),
		name: text(site, 'name', `${where}.name`, key),
		rollback: optionalText(site, 'rollback', `${where}.rollback`),
		verify: readSteps(site, 'verify', where),
	};
}

/** Reads `ship.sites`, checking that each `first` names another site that has no `first` of its own. */
export function readSites(source: Json): Record<string, Site> {
	const sites: Record<string, Site> = {};
	const entries = Object.entries(section(source, 'sites'));
	for (const [key, value] of entries) {
		if (!/^[\w-]+$/.test(key)) {
			throw new ConfigError(`${configFileName}: ship.sites "${key}" may only use letters, digits, "-" and "_".`);
		}

		sites[key] = readSite(key, isObject(value) ? value : {});
	}

	for (const [key, site] of Object.entries(sites)) {
		if (site.first === null) {
			continue;
		}

		const first = sites[site.first];
		if (first === undefined || site.first === key || first.first !== null) {
			throw new ConfigError(
				`${configFileName}: "ship.sites.${key}.first" must name another site that has no "first" of its own.`,
			);
		}
	}

	return sites;
}
