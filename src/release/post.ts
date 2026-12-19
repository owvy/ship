// The Slack release post, free of I/O. A main message with one summary line
// and each feature's headline, then one reply per feature in its thread. A
// feature is a pull request that saved media or a release note; every other
// pull request only counts toward "smaller fixes and updates", which links to
// the full comparison on GitHub.

import type { ShippedAction } from '../changelog/actions.js';
import type { ReleaseNote } from '../changelog/media.js';
import type { Rollback } from './reporter.js';

import { plural } from '../lib/text.js';

/** A file attached to a feature's reply. */
interface ReleaseFile {
	readonly bytes: Uint8Array;
	readonly name: string;
}

/** A pull request a deploy shipped, with its media when it saved any. */
export interface ShippedPullRequest {
	readonly files: readonly ReleaseFile[];
	readonly note: ReleaseNote | null;
	readonly number: number;
	readonly title: string;
}

/** The post: the channel message first, then one thread reply per feature. */
export interface ReleasePost {
	readonly features: readonly {
		readonly files: readonly ReleaseFile[];
		readonly number: number;
		readonly text: string;
	}[];
	readonly header: { readonly text: string };
}

/** What `releasePost` needs. */
export interface ReleaseInput {
	/** What people must do for this release, such as setting a new key. */
	readonly actions?: readonly ShippedAction[];
	/** The deployed commit's short hash. */
	readonly commit: string;
	/** The previous deploy's short hash, or null for the first. */
	readonly deployed: string | null;
	/** How many commits came without a pull request. */
	readonly otherCommits: number;
	/** Newest first, as git lists them. */
	readonly pullRequests: readonly ShippedPullRequest[];
	/** `https://github.com/owner/name`. */
	readonly repositoryUrl: string;
	readonly siteName: string;
	/** The environment's `url`, linked from its name; null or left out when it has none. */
	readonly siteUrl?: string | null;
}

/**
 * Slack's mrkdwn for plain text: `&`, `<` and `>` escaped (Slack reads them
 * as links and mentions), and Markdown's **bold** as Slack's *bold*.
 */
export function slackText(markdown: string): string {
	return markdown
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll(/\*\*([^*]+)\*\*/g, '*$1*');
}

/** Slack's `<url|label>` links as their label alone. */
const plain = (text: string): string => text.replaceAll(/<[^<>|]*\|([^<>]*)>/g, '$1');

const commitLink = (repositoryUrl: string, sha: string): string => `<${repositoryUrl}/commit/${sha}|${sha}>`;

/** A feature's headline: its release note's, else its title. Shown in bold. */
const headline = ({ note, title }: ShippedPullRequest): string =>
	slackText((note?.headline ?? title).replaceAll('**', ''));

/** The short line posted when deploying `siteName` failed. */
export function failureMessage(options: {
	readonly commit: string;
	/** The site that was shipping, when an earlier one failed first. */
	readonly failedAt?: string;
	readonly reason: string;
	readonly repositoryUrl: string;
	readonly siteName: string;
}): string {
	const { commit, failedAt = options.siteName, reason, repositoryUrl, siteName } = options;
	const firstLine = reason.split('\n').find((line) => line.trim() !== '') ?? 'see the deploy output';
	const where =
		failedAt === siteName
			? `to ${siteName} failed`
			: `to ${siteName} failed on ${failedAt}, first, so ${siteName} wasn't changed`;
	return `:warning: Deploying ${commitLink(repositoryUrl, commit)} ${where}: ${slackText(firstLine.trim().slice(0, 300))}`;
}

/** The line posted when `siteName` is back on an earlier deploy. */
export function rollbackMessage(
	options: Rollback & { readonly repositoryUrl: string; readonly siteName: string },
): string {
	const { commit, from, pullRequests, repositoryUrl, siteName } = options;
	const gone = pullRequests.map(({ number }) => `<${repositoryUrl}/pull/${number}|#${number}>`).join(', ');
	const header = `:rewind: *${siteName} is back on an earlier deploy*: ${commitLink(repositoryUrl, commit)}, instead of ${commitLink(repositoryUrl, from)}`;
	return gone === '' ? header : `${header} · no longer live: ${gone}`;
}

function headerText(input: ReleaseInput, features: readonly ShippedPullRequest[], others: number): string {
	const { commit, deployed, repositoryUrl, siteName, siteUrl = null } = input;
	const site = siteUrl === null ? siteName : `<${siteUrl}|${siteName}>`;
	const updated = `:rocket: *${site} is updated*`;
	if (deployed === null) {
		return `${updated} · to ${commitLink(repositoryUrl, commit)}, the first recorded deploy`;
	}

	if (others === 0 && features.length === 0) {
		return `${updated} · nothing new merged since the last deploy`;
	}

	const all = `<${repositoryUrl}/compare/${deployed}...${commit}|see all on GitHub>`;
	const also = features.length > 0 ? 'also ' : '';
	const summary = [
		updated,
		...(features.length > 0 ? [plural(features.length, 'new thing', 'new things')] : []),
		...(others > 0 ? [`${also}${plural(others, 'smaller fix or update', 'smaller fixes and updates')} (${all})`] : []),
	].join(' · ');
	return features.length === 0
		? [summary, ...actionLines(input)].join('\n')
		: [
				summary,
				...actionLines(input),
				...features.map((feature) => `• ${headline(feature)}`),
				'_Pictures and details in the thread_ :point_down:',
			].join('\n');
}

/** A line for each action, right under the summary: they matter more than what is new. */
const actionLines = ({ actions = [], repositoryUrl }: ReleaseInput): string[] =>
	actions.map(
		({ number, text }) =>
			`:warning: *Action needed* (<${repositoryUrl}/pull/${number}|#${number}>): ${slackText(text)}`,
	);

/** The release post, features oldest merge first. */
export function releasePost(input: ReleaseInput): ReleasePost {
	const features = input.pullRequests.filter(({ files, note }) => files.length > 0 || note !== null).toReversed();
	const others = input.pullRequests.length - features.length + input.otherCommits;
	return {
		features: features.map((feature) => ({
			files: feature.files,
			number: feature.number,
			text: [
				`*${headline(feature)}* <${input.repositoryUrl}/pull/${feature.number}|#${feature.number}>`,
				...(feature.note?.bullets ?? []).map((bullet) => `• ${slackText(bullet)}`),
			].join('\n'),
		})),
		header: { text: headerText(input, features, others) },
	};
}

/** The post as plain text, to preview it in a terminal. */
export function formatReleasePreview(post: ReleasePost): string {
	return [
		plain(post.header.text),
		...post.features.map(({ files, text }) => ['', plain(text), ...files.map(({ name }) => `  [${name}]`)].join('\n')),
	].join('\n');
}
