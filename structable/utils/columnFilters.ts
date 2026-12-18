/** reference: the column holds node ids; its filter keeps rows referring to chosen nodes (`col=id1,id2`). */
export type ColType = 'numeric' | 'text' | 'categorical' | 'boolean' | 'reference';

export function colType(col: { filterType?: ColType | null }): ColType | null {
  return col.filterType ?? null;
}

export function colFilterParam(col: { id: string; filterType?: ColType | null }): string | null {
  const t = col.filterType;
  // A column's filter acts on that column only (never the whole-table search `q`, which is the search box's).
  if (t === 'text') return `${col.id}_like`;
  if (t === 'numeric') return `${col.id}_min`;
  if (t === 'categorical' || t === 'boolean' || t === 'reference') return col.id;
  return null;
}

export function colFilterPlaceholder(col: { filterType?: ColType | null }): string {
  const t = col.filterType;
  if (t === 'numeric') return 'Min value…';
  if (t === 'text') return 'Contains…';
  if (t === 'categorical') return 'Exact value (comma = OR)…';
  return 'Value…';
}
