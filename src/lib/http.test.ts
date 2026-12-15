import { describe, expect, it, vi } from 'vitest';

import { request } from './http.js';

/** A fetch that answers from `replies` in order; an Error entry is thrown as a network error. */
function sequence(replies: readonly (Error | Response)[]): { calls: () => number; send: typeof fetch } {
	let index = 0;
	const send: typeof fetch = async () => {
		const reply = replies[index] ?? new Response('none left', { status: 599 });
		index += 1;
		if (reply instanceof Error) {
			throw reply;
		}

		return reply;
	};
	return { calls: () => index, send };
}

const answer = (status: number, headers: Record<string, string> = {}): Response =>
	new Response(status === 204 ? null : 'body', { headers, status });

describe('request', () => {
	it('tries a 429 again after the wait the server asks for', async () => {
		const waits: number[] = [];
		const { calls, send } = sequence([answer(429, { 'retry-after': '2' }), answer(200)]);
		const response = await request(
			send,
			'https://slack.com/api/chat.postMessage',
			{ method: 'POST' },
			{
				wait: async (milliseconds) => {
					waits.push(milliseconds);
				},
			},
		);
		expect([response.status, calls(), waits]).toStrictEqual([200, 2, [2000]]);
	});

	it('does not send a request that may have done something twice', async () => {
		const failing = sequence([answer(502), answer(200)]);
		const response = await request(failing.send, 'https://slack.com/api/x', { method: 'POST' });
		expect([response.status, failing.calls()]).toStrictEqual([502, 1]);

		const offline = sequence([new Error('socket hang up'), answer(200)]);
		await expect(request(offline.send, 'https://slack.com/api/x', { method: 'POST' })).rejects.toThrow(
			'socket hang up',
		);
		expect(offline.calls()).toBe(1);
	});

	it('tries a read again after network errors and 5xx, waiting longer each time', async () => {
		const waits: number[] = [];
		const wait = async (milliseconds: number): Promise<void> => {
			waits.push(milliseconds);
		};
		const { calls, send } = sequence([new Error('reset'), answer(503), answer(200)]);
		const response = await request(send, 'https://api.github.com/x', {}, { idempotent: true, wait });
		expect([response.status, calls(), waits]).toStrictEqual([200, 3, [1000, 2000]]);

		const down = sequence([answer(503), answer(503), answer(503), answer(200)]);
		const last = await request(down.send, 'https://api.github.com/x', {}, { idempotent: true, wait });
		expect([last.status, down.calls()]).toStrictEqual([503, 3]);
	});

	it('gives up on a server that does not answer, naming only its host', async () => {
		const hanging: typeof fetch = async (_url, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => {
					reject(init.signal?.reason);
				});
			});
		await expect(request(hanging, 'https://files.slack.com/upload/v1/SECRET', {}, { timeout: 20 })).rejects.toThrow(
			/^files\.slack\.com did not answer within 0\.02 seconds\.$/,
		);
	});

	it('tries exactly a 500 again on a read, and drops the body of an answer with none', async () => {
		const wait = async (): Promise<void> => {};
		const { calls, send } = sequence([new Response(null, { status: 500 }), answer(200)]);
		const response = await request(send, 'https://api.github.com/x', {}, { idempotent: true, wait });
		expect([response.status, calls()]).toStrictEqual([200, 2]);

		const client = sequence([answer(404), answer(200)]);
		const missing = await request(client.send, 'https://api.github.com/x', {}, { idempotent: true, wait });
		expect([missing.status, client.calls()]).toStrictEqual([404, 1]);
	});

	it('waits 1 second by default when the server asks for no wait', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		try {
			const { calls, send } = sequence([answer(429, { 'retry-after': 'soon' }), answer(200)]);
			const pending = request(send, 'https://slack.com/api/x', { method: 'POST' });
			await vi.advanceTimersByTimeAsync(999);
			expect(calls()).toBe(1);
			await vi.advanceTimersByTimeAsync(1);
			expect((await pending).status).toBe(200);
			expect(calls()).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('waits a minute at most, whatever the server asks for', async () => {
		const waits: number[] = [];
		const { send } = sequence([
			answer(429, { 'retry-after': '3600' }),
			answer(429, { 'retry-after': '0' }),
			answer(200),
		]);
		await request(
			send,
			'https://slack.com/api/x',
			{},
			{
				wait: async (milliseconds) => {
					waits.push(milliseconds);
				},
			},
		);
		expect(waits).toStrictEqual([60_000, 2000]);
	});

	it('keeps the timeout as the cause and passes other failures on as they are', async () => {
		const timedOut = new DOMException('The operation timed out.', 'TimeoutError');
		const failure = request(async () => Promise.reject(timedOut), 'https://api.vercel.com/v10/x?token=t', {});
		await expect(failure).rejects.toThrow(/^api\.vercel\.com did not answer within 30 seconds\.$/);
		await expect(failure).rejects.toHaveProperty('cause', timedOut);

		const aborted = new DOMException('Stopped.', 'AbortError');
		await expect(request(async () => Promise.reject(aborted), 'https://a.test/', {})).rejects.toBe(aborted);
		class TimeoutError extends Error {
			override readonly name = 'TimeoutError';
		}
		const named = new TimeoutError('Not a DOMException.');
		await expect(request(async () => Promise.reject(named), 'https://a.test/', {})).rejects.toBe(named);
	});
});
