/** An error's message, or the value as text. */
export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `1 file`, `3 files`. */
export const plural = (amount: number, one: string, many: string): string => `${amount} ${amount === 1 ? one : many}`;

/** A command's output as lines; none for empty output. */
export const lines = (output: string): string[] => (output === '' ? [] : output.split('\n'));

/** `items` with each value once, in the order first seen; `identity` says when two are the same. */
export const unique = <Item>(items: readonly Item[], identity: (item: Item) => unknown = (item) => item): Item[] =>
	items.filter((item, index) => items.findIndex((other) => identity(other) === identity(item)) === index);

/** How many single-letter edits turn `a` into `b` (Levenshtein). Option names are ASCII, so UTF-16 units do. */
function distance(a: string, b: string): number {
	const letters = (word: string): string[] => Array.from({ length: word.length }, (_, index) => word.charAt(index));
	const firstRow = Array.from({ length: b.length + 1 }, (_, index) => index);
	const lastRow = letters(a).reduce<readonly number[]>(
		(previous, letter, row) =>
			letters(b).reduce<readonly number[]>(
				(current, other, column) => [
					...current,
					Math.min(
						(previous[column + 1] ?? 0) + 1,
						(current[column] ?? 0) + 1,
						(previous[column] ?? 0) + (letter === other ? 0 : 1),
					),
				],
				[row + 1],
			),
		firstRow,
	);
	return lastRow.at(-1) ?? 0;
}

/** The candidate closest to a misspelt `word`, when it is near enough to be what was meant. */
export function closest(word: string, candidates: readonly string[]): string | null {
	const [best] = candidates
		.map((candidate) => ({ candidate, edits: distance(word, candidate) }))
		.toSorted((a, b) => a.edits - b.edits);
	return best !== undefined && best.edits <= 3 ? best.candidate : null;
}
