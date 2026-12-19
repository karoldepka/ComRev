/**
 * A board's stacking order is the order of its items in the board's list of children (like an outline's): a change
 * of it is sent as moves of items in that list, which the server merges like any other moves. Excalidraw's own
 * stacking keys stay on each page: pages would tidy them differently and save that back and forth without end.
 */

/** One item put in its new place in the list: right after `afterId`, or (first) right before `beforeId`. */
export type OrderMove = { itemId: string; afterId: string; beforeId: string };

/** The items of `order` that keep their places: the longest run of them still in their old order. */
function keptInOrder(order: readonly string[], oldPlace: Map<string, number>): Set<string> {
  // Longest increasing run of old places (patience sorting), with the way back to read it out.
  const tails: number[] = [];
  const previous: number[] = new Array(order.length).fill(-1);
  order.forEach((id, index) => {
    const place = oldPlace.get(id) ?? 0;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((oldPlace.get(order[tails[middle]]) ?? 0) < place) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? tails[low - 1] : -1;
    tails[low] = index;
  });
  const kept = new Set<string>();
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]) kept.add(order[index]);
  return kept;
}

/**
 * The fewest moves that turn the list `before` into `after` (items in only one of them are left alone: new ones are
 * placed as they are made, removed ones are taken out by their removal). In the order to send them.
 */
export function orderMoves(before: readonly string[], after: readonly string[]): OrderMove[] {
  const oldPlace = new Map(before.map((id, index) => [id, index]));
  const common = after.filter((id) => oldPlace.has(id));
  const kept = keptInOrder(common, oldPlace);
  const firstKept = common.find((id) => kept.has(id)) ?? '';
  return common.flatMap((id, index): OrderMove[] => {
    if (kept.has(id)) return [];
    return [index > 0 ? { itemId: id, afterId: common[index - 1], beforeId: '' } : { itemId: id, afterId: '', beforeId: firstKept }];
  });
}

/**
 * `elements` with those of the list's items in the list's order, each in one of the slots such elements had (the
 * rest stay where they are); null when they are in that order already.
 */
export function sortedLike<T>(elements: readonly T[], itemOf: (element: T) => string | undefined, order: readonly string[]): T[] | null {
  const place = new Map(order.map((id, index) => [id, index]));
  const slots: number[] = [];
  elements.forEach((element, index) => {
    const id = itemOf(element);
    if (id !== undefined && place.has(id)) slots.push(index);
  });
  const placeOf = (element: T) => place.get(itemOf(element) as string) ?? 0;
  const sorted = slots.map((slot) => elements[slot]).sort((first, second) => placeOf(first) - placeOf(second));
  if (sorted.every((element, index) => element === elements[slots[index]])) return null;
  const result = [...elements];
  slots.forEach((slot, index) => { result[slot] = sorted[index]; });
  return result;
}
