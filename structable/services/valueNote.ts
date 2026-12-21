/**
 * A note on a cell's value, for any type: "yes — the docs say so", "42 (counted in March)". Rich text kept beside
 * the value (field `<column>__value_note`, like a formula: sync_model/src/conflict.rs), so the value stays what it
 * is for sorting, filters, totals and formulas, and every column has it without setting anything up.
 *
 * Not a remark: a remark (comment, note) is a separate object with its author and replies, shown as a dot; a value
 * note is part of the cell, shown with its value, and edited like the value (Alt+N, or the cell's menu).
 */
import type { DataRow } from '../types/table';

const VALUE_NOTE_SUFFIX = '__value_note';

/** The field holding the notes on the values of this column. */
export const valueNoteField = (columnId: string): string => `${columnId}${VALUE_NOTE_SUFFIX}`;

/** The column whose values' notes this field holds, if it is such a field. */
export function columnOfValueNoteField(fieldId: string): string | undefined {
  return fieldId.endsWith(VALUE_NOTE_SUFFIX) ? fieldId.slice(0, -VALUE_NOTE_SUFFIX.length) : undefined;
}

/** Whether a note says anything: words or a picture, not only formatting tags and spaces. */
const saysSomething = (text: string): boolean => text.replace(/<(?!img\b)[^>]*>/gi, '').replace(/&nbsp;|\s/g, '') !== '';

/** The note on a cell's value; undefined when it has none (blank counts as none). */
export function valueNoteOf(row: DataRow | undefined, columnId: string): string | undefined {
  const note = row?.[valueNoteField(columnId)];
  return typeof note === 'string' && saysSomething(note) ? note : undefined;
}

/** What is stored for a note typed: blank is no note (null), so an emptied note leaves nothing behind. */
export const storedValueNote = (text: string): string | null => (saysSomething(text) ? text : null);
