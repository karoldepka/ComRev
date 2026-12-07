/**
 * Children lists that put `itemId` where it was in `target` (each parent's children list at that time), keeping
 * everything else as it is now: children added, removed or moved meanwhile (here or on another device) stay.
 * The item goes right after the nearest of its former predecessors that is still there (else right before the
 * nearest former successor, else first). A parent whose `target` list lacks the item loses it.
 * Used to undo / redo moves, indents and reorders.
 */
export function placeAsIn(itemId: string, target: Map<string, string[]>, currentListOf: (parentId: string) => string[]): Map<string, string[]> {
  const lists = new Map<string, string[]>();
  for (const [parentId, wanted] of target) {
    const now = currentListOf(parentId).filter((id) => id !== itemId);
    const at = wanted.indexOf(itemId);
    if (at < 0) {
      lists.set(parentId, now);
      continue;
    }
    const predecessor = wanted.slice(0, at).reverse().find((id) => now.includes(id));
    if (predecessor !== undefined) {
      const index = now.indexOf(predecessor) + 1;
      lists.set(parentId, [...now.slice(0, index), itemId, ...now.slice(index)]);
      continue;
    }
    const successor = wanted.slice(at + 1).find((id) => now.includes(id));
    const index = successor !== undefined ? now.indexOf(successor) : 0;
    lists.set(parentId, [...now.slice(0, index), itemId, ...now.slice(index)]);
  }
  return lists;
}
