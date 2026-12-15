/**
 * `make`, called the first time only: later calls get the first call's
 * result, whatever they pass. The one place ship keeps state between calls.
 */
export function once<Arguments extends readonly unknown[], Result>(
	make: (...given: Arguments) => Result,
): (...given: Arguments) => Result {
	const made: { readonly result: Result }[] = [];
	return (...given) => {
		const [first] = made;
		if (first !== undefined) {
			return first.result;
		}

		const result = make(...given);
		// eslint-disable-next-line functional/immutable-data -- the memo: the first result is kept for later calls
		made.push({ result });
		return result;
	};
}
