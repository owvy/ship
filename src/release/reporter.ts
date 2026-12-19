// What a deploy tells the outside, such as a Slack channel or GitHub. Core
// only says how each environment's deploy goes (started, live, failed,
// shipped); each reporter in its `reportTo` decides what that means for its
// channel. A reporter never fails a deploy: what it throws is a warning.

import type { PluginContext } from '../keys/plugin.js';
import type { ReleaseInput } from './post.js';

import { describeSharedKey, isKeyReference, type KeyReference } from '../keys/keys.js';

/** What a deploy shipped: the pull requests with their media and release notes, and where. */
export type Release = ReleaseInput & {
	/** The deployed commit, full; `commit` is its short hash. */
	readonly sha: string;
};

/** Why an environment's deploy failed. */
export interface DeployFailure {
	/** The environment that failed, by name; another one when an environment it depends on failed first. */
	readonly failedAt: string;
	/** Whether it is live anyway: deployed, but its `afterDeploy` failed. */
	readonly live: boolean;
	/** What went wrong, one sentence, such as "`vercel deploy` exited with 1." */
	readonly reason: string;
}

/** An environment put back on an earlier deploy by `owvy-ship rollback`. */
export interface Rollback {
	/** The commit that is live again, short. */
	readonly commit: string;
	/** The commit that was live before, short. */
	readonly from: string;
	/** The pull requests that are no longer live, newest first. */
	readonly pullRequests: readonly { readonly number: number; readonly title: string }[];
}

/** How a started deploy ends: live, then maybe failed if `afterDeploy` fails; or failed. */
export interface DeployOutcome {
	readonly failed?: (failure: DeployFailure) => Promise<void>;
	readonly live?: () => Promise<void>;
}

/** What a reporter does for one deploy of one environment. Leave out what it ignores. */
export interface DeployReport {
	/** An earlier deploy is live again and `afterDeploy` passed. `started` and its outcome hear a rollback too. */
	readonly rolledBack?: (rollback: Rollback) => Promise<void>;
	/** Live, `afterDeploy` passed and the deploy is recorded: what shipped. */
	readonly shipped?: (release: Release) => Promise<void>;
	/** The environment's deploy begins; what it returns (or resolves to) hears how it ends. */
	readonly started?: () => DeployOutcome | Promise<DeployOutcome | undefined> | undefined;
	/** The deploy stopped before this environment began, such as an environment it depends on failing. */
	readonly stopped?: (failure: DeployFailure) => Promise<void>;
}

/** What a reporter gets: the plugin context, the deploy, and ways to read its token and print. */
export interface ReporterContext extends PluginContext {
	/** The deployed commit, full. */
	readonly commit: string;
	/** The environment's key, such as `production`. */
	readonly environment: string;
	readonly print: (text: string) => void;
	/** A secret reference (`op://`, `env:`, `cmd:`) or a shared key, read and hidden from Actions logs. */
	readonly readToken: (source: TokenSource) => Promise<string>;
	/** `owner/name` on GitHub. */
	readonly repository: string;
	/** How messages name the environment: the host of its `url`, else its key. */
	readonly siteName: string;
	readonly siteUrl: string | null;
	/** Shows a spinner while `work` runs, in a terminal. */
	readonly waitFor: <Result>(label: string, work: () => Promise<Result>) => Promise<Result>;
}

/** Where a token is: a secret reference, or a shared key such as `slack.SLACK_BOT_TOKEN`. */
export type TokenSource = KeyReference | string;

/**
 * A channel a deploy is reported to, such as `slack({ channel })`: an
 * environment lists them in `reportTo`.
 */
export interface Reporter {
	/** For messages, such as `Slack #release`. */
	readonly name: string;
	/**
	 * Before the question, nothing sent yet: read what it needs, such as its
	 * token. Throwing only warns, and it hears nothing of this deploy.
	 */
	readonly prepare: (context: ReporterContext) => Promise<DeployReport>;
	/** The post `shipped` would send, as text, for `pending --preview` and `notify`. Only reporters with one can post again. */
	readonly preview?: (release: Release) => string;
	/** What it reads before the deploy, for `deploy --dry-run`, such as `the Slack token from env:SLACK_BOT_TOKEN`. */
	readonly reads?: string;
}

/** Whether `value` is a reporter, such as `slack({ ... })`. */
export const isReporter = (value: unknown): value is Reporter =>
	typeof value === 'object' &&
	value !== null &&
	'name' in value &&
	typeof value.name === 'string' &&
	'prepare' in value &&
	typeof value.prepare === 'function';

/** Whether `reporter` posts releases: it has a `preview`, so `notify` can send its post again. */
export const postsReleases = (reporter: Reporter): reporter is Reporter & Required<Pick<Reporter, 'preview'>> =>
	reporter.preview !== undefined;

/** Where a token is read from, for messages: the reference, or the shared key and its place. */
export const describeToken = (token: TokenSource): string => (isKeyReference(token) ? describeSharedKey(token) : token);
