// How a deploy is recorded: an annotated git tag per environment and
// deploy, `deploy/<env>/<UTC date>-<UTC time>`, pushed to origin. It needs
// no commit on main, and every clone sees it with `git fetch --tags`.

import type { Git } from '../lib/git.js';

import { lines } from '../lib/text.js';

const tagTime = /^\d{4}-\d{2}-\d{2}-\d{6}$/;

/** Every deploy tag of `site` starts with this. */
const deployTagPrefix = (site: string): string => `deploy/${site}/`;

/**
 * The tag for a deploy of `site` at `instant`, in UTC, such as
 * `deploy/app/2026-11-15-083012`. Names sort in the order deploys happened.
 */
export function deployTagName(site: string, instant: Date): string {
	const [date = '', time = ''] = instant.toISOString().split('T', 2);
	return `${deployTagPrefix(site)}${date}-${time.slice(0, 8).replaceAll(':', '')}`;
}

/** The first instant a tag can name after `tag`'s: tags count whole seconds, and the newest one says what is live. */
export function instantAfter(tag: string, now: Date): Date {
	const [date = '', time = ''] = deployTagTime(tag).split(' ', 2);
	const seconds = tag.slice(-2);
	return new Date(Math.max(now.getTime(), Date.parse(`${date}T${time}:${seconds}Z`) + 1000));
}

/** When the deploy `tag` happened, from its name: `2026-11-15 08:30 UTC`. */
export function deployTagTime(tag: string): string {
	const match = /(?<date>\d{4}-\d{2}-\d{2})-(?<hours>\d{2})(?<minutes>\d{2})\d{2}$/.exec(tag);
	if (match?.groups === undefined) {
		throw new TypeError(`${tag} is not a deploy tag.`);
	}

	const { date = '', hours = '', minutes = '' } = match.groups;
	return `${date} ${hours}:${minutes} UTC`;
}

/** The newest of `tags` that records a deploy of `site`, or null. */
export function latestDeployTag(tags: readonly string[], site: string): string | null {
	const prefix = deployTagPrefix(site);
	return (
		tags
			.filter((tag) => tag.startsWith(prefix) && tagTime.test(tag.slice(prefix.length)))
			.toSorted((a, b) => a.localeCompare(b))
			.at(-1) ?? null
	);
}

/** Fetches `site`'s deploy tags (and any `refs`, such as the default branch) from origin, and lists the tags. */
export async function fetchDeployTags(git: Git, site: string, ...refs: string[]): Promise<string[]> {
	const prefix = deployTagPrefix(site);
	await git('fetch', '--quiet', 'origin', ...refs, `+refs/tags/${prefix}*:refs/tags/${prefix}*`);
	return lines(await git('tag', '--list', `${prefix}*`));
}
