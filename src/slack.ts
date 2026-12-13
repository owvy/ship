// Sends the release post through Slack's Web API as a bot. The bot needs
// `chat:write` and `files:write` and must be a member of the channel.
// `fetch` is injected so tests never reach Slack.

import type { ReleasePost } from './release-post.js';

import { request } from './http.js';

/** How to reach Slack. */
export interface SlackClient {
	readonly channel: string;
	readonly fetch?: typeof fetch;
	readonly token: string;
}

type SlackReply = Readonly<Record<string, unknown>>;

const slackApi = 'https://slack.com/api/';

// The deploy is already live when Slack is called, so a hung connection
// must not hold the run open.
// Slack shares uploaded files a moment after files.completeUploadExternal
// answers, so the next feature waits that long to keep the thread in order.
const shareDelay = 3000;

const wait = async (milliseconds: number): Promise<void> => {
	await new Promise((resolve) => {
		setTimeout(resolve, milliseconds);
	});
};

const isReply = (value: unknown): value is SlackReply => typeof value === 'object' && value !== null;

function field(reply: SlackReply, key: string): string {
	const value = reply[key];
	if (typeof value !== 'string') {
		throw new TypeError(`Slack's reply has no ${key}.`);
	}

	return value;
}

/**
 * Calls a Slack Web API method with form-encoded fields, as every method
 * accepts. Slack answers 200 with `ok: false` on most errors, so both are
 * checked.
 */
async function callSlack(client: SlackClient, method: string, fields: Record<string, string>): Promise<SlackReply> {
	// A post may have gone out even when the answer didn't arrive, so only a
	// 429 (refused before anything happened) is tried again.
	const response = await request(client.fetch ?? fetch, `${slackApi}${method}`, {
		body: new URLSearchParams(fields),
		headers: { authorization: `Bearer ${client.token}` },
		method: 'POST',
	});
	const reply: unknown = response.ok ? await response.json() : null;
	if (!isReply(reply) || reply['ok'] !== true) {
		const error = isReply(reply) && typeof reply['error'] === 'string' ? reply['error'] : `HTTP ${response.status}`;
		throw new Error(`Slack's ${method} failed: ${error}`);
	}

	return reply;
}

/** Posts one message to the channel, such as a failed deploy. */
export async function postLine(client: SlackClient, text: string): Promise<void> {
	await callSlack(client, 'chat.postMessage', { channel: client.channel, text, unfurl_links: 'false' });
}

async function postFeature(
	client: SlackClient,
	feature: ReleasePost['features'][number],
	thread: { channel: string; ts: string },
): Promise<void> {
	if (feature.files.length === 0) {
		await callSlack(client, 'chat.postMessage', {
			channel: thread.channel,
			text: feature.text,
			thread_ts: thread.ts,
			unfurl_links: 'false',
		});
		return;
	}

	const send = client.fetch ?? fetch;
	const uploaded: { id: string; title: string }[] = [];
	for (const { bytes, name } of feature.files) {
		const reply = await callSlack(client, 'files.getUploadURLExternal', {
			filename: name,
			length: String(bytes.byteLength),
		});
		// Sending the same file to its upload address twice does no harm.
		const response = await request(
			send,
			field(reply, 'upload_url'),
			{ body: bytes, method: 'POST' },
			{ idempotent: true },
		);
		if (!response.ok) {
			throw new Error(`Uploading ${name} to Slack failed: HTTP ${response.status}`);
		}

		uploaded.push({ id: field(reply, 'file_id'), title: name });
	}

	await callSlack(client, 'files.completeUploadExternal', {
		channel_id: thread.channel,
		files: JSON.stringify(uploaded),
		initial_comment: feature.text,
		thread_ts: thread.ts,
	});
}

/**
 * Posts the header to the channel, then each feature in its thread with its
 * files under its text. A feature that fails leaves the others to post,
 * then the call fails naming it. `pause` waits after each upload.
 */
export async function postRelease(
	client: SlackClient,
	post: ReleasePost,
	pause: () => Promise<void> = async () => {
		await wait(shareDelay);
	},
): Promise<{ channel: string; ts: string }> {
	const reply = await callSlack(client, 'chat.postMessage', {
		channel: client.channel,
		text: post.header.text,
		unfurl_links: 'false',
	});
	const thread = { channel: field(reply, 'channel'), ts: field(reply, 'ts') };
	const failures: string[] = [];
	for (const feature of post.features) {
		try {
			await postFeature(client, feature, thread);
			if (feature.files.length > 0) {
				await pause();
			}
		} catch (error) {
			failures.push(`#${feature.number}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	if (failures.length > 0) {
		throw new Error(`Some features weren't posted. ${failures.join(' ')}`);
	}

	return thread;
}
