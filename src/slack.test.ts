import { postLine, postRelease } from './slack.js';

interface Call {
	readonly body: unknown;
	readonly url: string;
}

function fakeSlack(failOn?: string) {
	const calls: Call[] = [];
	let uploads = 0;
	const fetchFake: typeof fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : input.toString();
		const { body } = init ?? {};
		calls.push({ body: body instanceof URLSearchParams ? Object.fromEntries(body) : body, url });
		const method = url.replace('https://slack.com/api/', '');
		if (method === failOn) {
			return Response.json({ error: 'not_in_channel', ok: false });
		}

		if (method === 'files.getUploadURLExternal') {
			uploads += 1;
			return Response.json({ file_id: `F${uploads}`, ok: true, upload_url: `https://upload.test/${uploads}` });
		}

		return url.startsWith('https://upload.test/')
			? new Response('OK')
			: Response.json({ channel: 'C1', ok: true, ts: '111.222' });
	};
	return { calls, fetchFake };
}

const post = {
	features: [
		{ files: [{ bytes: new Uint8Array([1, 2]), name: 'a.png' }], number: 5, text: '*Five*' },
		{ files: [], number: 6, text: '*Six*' },
	],
	header: { text: 'Header' },
};

describe('postRelease', () => {
	it('posts the header, then each feature in its thread with its files', async () => {
		const { calls, fetchFake } = fakeSlack();
		const thread = await postRelease({ channel: '#release', fetch: fetchFake, token: 'xoxb' }, post, async () => {});
		expect(thread).toStrictEqual({ channel: 'C1', ts: '111.222' });
		expect(calls.map(({ url }) => url)).toStrictEqual([
			'https://slack.com/api/chat.postMessage',
			'https://slack.com/api/files.getUploadURLExternal',
			'https://upload.test/1',
			'https://slack.com/api/files.completeUploadExternal',
			'https://slack.com/api/chat.postMessage',
		]);
		expect(calls[0]?.body).toStrictEqual({ channel: '#release', text: 'Header', unfurl_links: 'false' });
		expect(calls[3]?.body).toStrictEqual({
			channel_id: 'C1',
			files: '[{"id":"F1","title":"a.png"}]',
			initial_comment: '*Five*',
			thread_ts: '111.222',
		});
		expect(calls[4]?.body).toStrictEqual({ channel: 'C1', text: '*Six*', thread_ts: '111.222', unfurl_links: 'false' });
	});

	it('posts the other features when one fails, then names it', async () => {
		const { calls, fetchFake } = fakeSlack('files.completeUploadExternal');
		await expect(
			postRelease({ channel: '#release', fetch: fetchFake, token: 'xoxb' }, post, async () => {}),
		).rejects.toThrow("Some features weren't posted. #5: Slack's files.completeUploadExternal failed: not_in_channel");
		expect(calls.at(-1)?.body).toMatchObject({ text: '*Six*' });
	});
});

describe('postLine', () => {
	it('fails with Slack’s error', async () => {
		const { fetchFake } = fakeSlack('chat.postMessage');
		await expect(postLine({ channel: '#release', fetch: fetchFake, token: 'xoxb' }, 'Hi')).rejects.toThrow(
			"Slack's chat.postMessage failed: not_in_channel",
		);
	});
});
