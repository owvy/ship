/**
 * `items` mapped by `work` one at a time, in order: for work that prints,
 * asks or must not overlap, where `Promise.all` would run it all at once.
 */
export const inOrder = async <Item, Result>(
	items: readonly Item[],
	work: (item: Item, index: number) => Promise<Result>,
): Promise<Result[]> =>
	items.reduce<Promise<Result[]>>(
		async (previous, item, index) => [...(await previous), await work(item, index)],
		Promise.resolve([]),
	);
