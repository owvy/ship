/** HTTP requests that give up in time, and try again when that is safe. */

export interface RequestOptions {
	/** Tries in all, the first one included. Default 3. */
	readonly attempts?: number;
	/**
	 * Whether sending it twice does no harm, as for reads and upserts. Then
	 * network errors, timeouts and 5xx answers are tried again too; otherwise
	 * only a 429, which the server sends before doing anything.
	 */
	readonly idempotent?: boolean;
	/** Milliseconds each try may take. Default 30 seconds. */
	readonly timeout?: number;
	/** Waits between tries; tests pass one that returns at once. */
	readonly wait?: (milliseconds: number) => Promise<void>;
}

const sleep = async (milliseconds: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, milliseconds);
	});

/** The wait before the next try: what the server asks for in Retry-After, else 1 s, 2 s, 4 s…; a minute at most. */
function delayAfter(attempt: number, response: Response | null): number {
	const asked = Number(response?.headers.get('retry-after') ?? '');
	const seconds = Number.isFinite(asked) && asked > 0 ? asked : 2 ** (attempt - 1);
	return Math.min(seconds, 60) * 1000;
}

/** A timeout in words that name the host, never the full address (it may carry a token). */
const readable = (error: unknown, url: string | URL, timeout: number): unknown =>
	error instanceof DOMException && error.name === 'TimeoutError'
		? new Error(`${new URL(url).host} did not answer within ${timeout / 1000} seconds.`, { cause: error })
		: error;

/** One try: the answer, or what went wrong on the way. */
async function tryOnce(
	send: typeof fetch,
	url: string | URL,
	init: RequestInit,
	timeout: number,
): Promise<Response | { readonly failure: unknown }> {
	try {
		return await send(url, { ...init, signal: AbortSignal.timeout(timeout) });
	} catch (error) {
		return { failure: readable(error, url, timeout) };
	}
}

/**
 * `send(url, init)` with a timeout on each try. A 429 is tried again after
 * the wait the server asks for; with `idempotent`, so are network errors,
 * timeouts and 5xx answers. The last answer is returned as it is, so the
 * caller still decides what a 4xx or 5xx means.
 */
export async function request(
	send: typeof fetch,
	url: string | URL,
	init: RequestInit,
	options: RequestOptions = {},
): Promise<Response> {
	const { attempts = 3, idempotent = false, timeout = 30_000, wait = sleep } = options;
	for (let attempt = 1; attempt < attempts; attempt += 1) {
		const outcome = await tryOnce(send, url, init, timeout);
		if (!(outcome instanceof Response)) {
			if (!idempotent) {
				throw outcome.failure;
			}

			await wait(delayAfter(attempt, null));
		} else if (outcome.status === 429 || (idempotent && outcome.status >= 500)) {
			await outcome.body?.cancel();
			await wait(delayAfter(attempt, outcome));
		} else {
			return outcome;
		}
	}

	const last = await tryOnce(send, url, init, timeout);
	if (last instanceof Response) {
		return last;
	}

	throw last.failure;
}
