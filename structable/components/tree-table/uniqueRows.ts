import logger from '../../utils/logger';
import type { DataRow } from '../../types/table';

const idOf = (row: DataRow) => String(row['id'] ?? '');

/**
 * The rows with each node once: a node listed twice is shown twice (and React mixes up their identity).
 * The copy keeps the first one's place and the last one's values (the newest). Duplicates are a bug
 * somewhere upstream, so they are logged with the stack of the update that made them.
 */
export function uniqueRows(rows: DataRow[]): DataRow[] {
  const lastById = new Map<string, DataRow>();
  for (const row of rows) lastById.set(idOf(row), row);
  if (lastById.size === rows.length) return rows;
  const duplicateIds = [...new Set(rows.map(idOf).filter((id, index, ids) => ids.indexOf(id) !== index))];
  logger.warn({ duplicateIds, stack: new Error('duplicate rows').stack }, 'rows: a node was listed more than once; keeping one');
  const placed = new Set<string>();
  return rows.flatMap((row) => {
    const id = idOf(row);
    if (placed.has(id)) return [];
    placed.add(id);
    return [lastById.get(id) ?? row];
  });
}
