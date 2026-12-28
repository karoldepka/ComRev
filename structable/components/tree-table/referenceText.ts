import type { DataRow } from '../../types/table';
import { parseCellText, type ParsedCell } from './cellText';
import { isReferenceColumn, type Column } from './columns';
import { rowTitle } from './search';

type ReferenceColumn = Column & { refTableId: string };

const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** The nodes among `choices` that a text names, any case: one, or (where the cell holds several) a list of names. */
function nodesNamed(choices: readonly DataRow[], isMultiple: boolean): (text: string) => ParsedCell {
  const idsByName = new Map<string, string[]>();
  for (const node of choices) {
    const key = nameKey(rowTitle(node));
    idsByName.set(key, [...idsByName.get(key) ?? [], String(node['id'] ?? '')]);
  }
  const one = (name: string): ParsedCell => {
    const [id, ...others] = idsByName.get(nameKey(name)) ?? [];
    if (id === undefined) return { ok: false, reason: `no node is called "${name.trim()}"` };
    return others.length === 0 ? { ok: true, value: id } : { ok: false, reason: `${others.length + 1} nodes are called "${name.trim()}"` };
  };
  return (text) => {
    if (text.trim() === '') return { ok: true, value: null };
    const whole = one(text);
    if (!isMultiple) return whole;
    if (whole.ok) return { ok: true, value: [whole.value] };
    const ids: unknown[] = [];
    for (const name of text.split(/[,;\n]/).filter((part) => part.trim() !== '')) {
      const named = one(name);
      if (!named.ok) return named;
      if (!ids.includes(named.value)) ids.push(named.value);
    }
    return { ok: true, value: ids };
  };
}

/** Reads text into a column's value as parseCellText does, and links to nodes by the nodes' names. */
export function cellTextReader(
  choicesOf: (column: ReferenceColumn) => readonly DataRow[], isMultiple: (column: ReferenceColumn) => boolean,
): (column: Column, text: string) => ParsedCell {
  const byColumn = new Map<string, (text: string) => ParsedCell>();
  return (column, text) => {
    if (!isReferenceColumn(column)) return parseCellText(column, text);
    const read = byColumn.get(column.id) ?? nodesNamed(choicesOf(column), isMultiple(column));
    byColumn.set(column.id, read);
    return read(text);
  };
}
