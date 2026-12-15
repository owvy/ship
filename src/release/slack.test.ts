import { requestUrl } from '../test/repo.js';
import { postLine, postRelease } from './slack.js';

interface Call {
	readonly authorization: string | null;
	readonly body: unknown;
	readonly method: string | undefined;
	readonly url: string;
}

function fakeSlack(failOn?: string) {
	const calls: Call[] = [];
	let uploads = 0;
	const fetchFake: typeof fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : input.toString();
		const { body } = init ?? {};
		calls.push({
			authorization: new Headers(init?.headers).get('authorization'),
			body: body instanceof URLSearchParams ? Object.fromEntries(body) : body,
			method: init?.method,
			url,
		});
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
		const pauses: string[] = [];
		const thread = await postRelease({ channel: '#release', fetch: fetchFake, token: 'xoxb' }, post, async () => {
			pauses.push(calls.at(-1)?.url ?? '');
		});
		expect(thread).toStrictEqual({ channel: 'C1', ts: '111.222' });
		// Only a feature with files waits for Slack to share them, right after its upload.
		expect(pauses).toStrictEqual(['https://slack.com/api/files.completeUploadExternal']);
		expect(
			calls.filter(({ url }) => url.startsWith('https://slack.com/')).map(({ authorization }) => authorization),
		).toStrictEqual(Array.from({ length: 4 }, () => 'Bearer xoxb'));
		expect(calls[1]?.body).toStrictEqual({ filename: 'a.png', length: '2' });
		expect(calls[2]).toMatchObject({ body: new Uint8Array([1, 2]), method: 'POST' });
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

	it('names every feature it could not post', async () => {
		const { fetchFake } = fakeSlack();
		const headerOnly: typeof fetch = async (input, init) => {
			const url = requestUrl(input);
			const isHeader = init?.body instanceof URLSearchParams && init.body.get('text') === 'Header';
			return url.endsWith('/files.completeUploadExternal') || (!isHeader && url.endsWith('/chat.postMessage'))
				? Response.json({ error: 'not_in_channel', ok: false })
				: fetchFake(input, init);
		};
		await expect(
			postRelease({ channel: '#release', fetch: headerOnly, token: 'xoxb' }, post, async () => {}),
		).rejects.toThrow(
			[
				"Some features weren't posted.",
				"#5: Slack's files.completeUploadExternal failed: not_in_channel",
				"#6: Slack's chat.postMessage failed: not_in_channel",
			].join(' '),
		);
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
	it('posts one line without link previews', async () => {
		const { calls, fetchFake } = fakeSlack();
		await postLine({ channel: '#release', fetch: fetchFake, token: 'xoxb' }, 'Deploy failed');
		expect(calls).toStrictEqual([
			{
				authorization: 'Bearer xoxb',
				body: { channel: '#release', text: 'Deploy failed', unfurl_links: 'false' },
				method: 'POST',
				url: 'https://slack.com/api/chat.postMessage',
			},
		]);
	});

	it('fails with Slack’s error', async () => {
		const { fetchFake } = fakeSlack('chat.postMessage');
		await expect(postLine({ channel: '#release', fetch: fetchFake, token: 'xoxb' }, 'Hi')).rejects.toThrow(
			"Slack's chat.postMessage failed: not_in_channel",
		);
	});
});

describe('Slack failures', () => {
	const client = (fetchFake: typeof fetch) => ({ channel: '#release', fetch: fetchFake, token: 'xoxb' });
	const header = { features: [], header: { text: 'Header' } };

	it('names the HTTP status when Slack gives no error, and a reply without its thread', async () => {
		await expect(
			postLine(
				client(async () => new Response('busy', { status: 400 })),
				'Hi',
			),
		).rejects.toThrow("Slack's chat.postMessage failed: HTTP 400");
		await expect(
			postLine(
				client(async () => Response.json({ ok: false })),
				'Hi',
			),
		).rejects.toThrow("Slack's chat.postMessage failed: HTTP 200");
		await expect(
			postRelease(
				client(async () => Response.json({ channel: 'C1', ok: true })),
				header,
			),
		).rejects.toThrow("Slack's reply has no ts.");
	});

	it('tries an upload again after a server error, and names a refused one', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const answers = [new Response('down', { status: 503 }), new Response('OK')];
		const { calls, fetchFake } = fakeSlack();
		const flaky: typeof fetch = async (input, init) =>
			requestUrl(input).startsWith('https://upload.test/')
				? (answers.shift() ?? new Response('OK'))
				: fetchFake(input, init);
		const posting = postRelease(client(flaky), { ...post, features: [post.features[0]!] }, async () => {});
		await vi.advanceTimersByTimeAsync(1000);
		await expect(posting).resolves.toStrictEqual({ channel: 'C1', ts: '111.222' });
		expect(calls.map(({ url }) => url).at(-1)).toBe('https://slack.com/api/files.completeUploadExternal');
		vi.useRealTimers();

		const refusing: typeof fetch = async (input, init) =>
			requestUrl(input).startsWith('https://upload.test/')
				? new Response('no', { status: 413 })
				: fetchFake(input, init);
		await expect(postRelease(client(refusing), post, async () => {})).rejects.toThrow(
			'#5: Uploading a.png to Slack failed: HTTP 413',
		);
	});
});
