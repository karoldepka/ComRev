/**
 * A cell changed on two devices that did not know of each other's change (one was offline, say): it shows the later
 * value, and both are kept beside it (field `<column>__conflict`, written by the server: sync_model/src/conflict.rs)
 * until someone chooses. Until then the cell stays marked, on every device.
 */
import type { DataRow } from '../types/table';
import { columnOfFormulaField } from './cellFormula';
import { columnOfValueNoteField } from './valueNote';

const CONFLICT_SUFFIX = '__conflict';

/** `hlc`: the edit the value comes from (the clock in its history entry). */
export type ConflictValue = { value: unknown; hlc: string };

/** A cell in conflict, and the values to choose from: the one it shows first. */
export type CellConflict = { rowId: string; columnId: string; options: (ConflictValue & { shown: boolean })[] };

/** The field holding the values in conflict of a cell of this column. */
export const cellConflictField = (columnId: string): string => `${columnId}${CONFLICT_SUFFIX}`;

/** The column whose cells' conflicts this field holds, if it is such a field. */
export function columnOfConflictField(fieldId: string): string | undefined {
  return fieldId.endsWith(CONFLICT_SUFFIX) ? fieldId.slice(0, -CONFLICT_SUFFIX.length) : undefined;
}

/** What a field kept beside a cell is called ("the formula in Price", "the note on Done"), if it is one. */
export function companionFieldName(fieldId: string, columnName: (columnId: string) => string): string | undefined {
  const calculated = columnOfFormulaField(fieldId);
  if (calculated) return `the formula in ${columnName(calculated)}`;
  const noted = columnOfValueNoteField(fieldId);
  if (noted) return `the note on ${columnName(noted)}`;
  const conflicting = columnOfConflictField(fieldId);
  return conflicting ? `the conflict in ${columnName(conflicting)}` : undefined;
}

const isConflictValue = (item: unknown): item is ConflictValue =>
  typeof item === 'object' && item !== null && 'value' in item && typeof (item as ConflictValue).hlc === 'string';

const isEmpty = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

const sameValue = (a: unknown, b: unknown) => (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);

/** The values to choose from in this cell; undefined when it is not in conflict. */
export function conflictOfCell(row: DataRow | undefined, columnId: string): CellConflict | undefined {
  const stored = row?.[cellConflictField(columnId)];
  if (!Array.isArray(stored)) return undefined;
  const values = stored.filter(isConflictValue);
  if (values.length === 0) return undefined;
  const current = row?.[columnId] ?? null;
  // Shown but in none of the edits: two texts merged, or the cell was changed again since.
  const shown = values.find((item) => sameValue(item.value, current)) ?? { value: current, hlc: '' };
  const others = values.filter((item) => item !== shown).reverse();
  return { rowId: String(row?.['id'] ?? ''), columnId, options: [{ ...shown, shown: true }, ...others.map((item) => ({ ...item, shown: false }))] };
}

/** Every cell in conflict of these rows (each row once), only of one node or one cell when given. */
export function conflictsIn(rows: DataRow[], only: { rowId?: string; columnId?: string } = {}): CellConflict[] {
  const conflicts = new Map<string, CellConflict>();
  for (const row of rows) {
    const rowId = String(row['id'] ?? '');
    if (only.rowId && rowId !== only.rowId) continue;
    for (const fieldId in row) {
      const columnId = columnOfConflictField(fieldId);
      if (!columnId || (only.columnId && columnId !== only.columnId)) continue;
      const conflict = conflictOfCell(row, columnId);
      if (conflict) conflicts.set(`${rowId}:${columnId}`, conflict);
    }
  }
  return [...conflicts.values()];
}

/** When an edit was made, from its clock ("<ms>-<counter>-<device>"); undefined when it has none. */
export function timeOfEdit(hlc: string): Date | undefined {
  const ms = /^(\d{13})-\d{5}-/.exec(hlc)?.[1];
  return ms ? new Date(Number(ms)) : undefined;
}
