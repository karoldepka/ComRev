import type { DataRow } from '../types/table';

export function readPath(row: DataRow, path: string[]): unknown {
  let value: unknown = row;
  for (const part of path) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** Whether a cell holds something: not empty text, an empty list, or a group / matrix cell with nothing in it. */
export function hasValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).some(hasValue);
  return true;
}

export function rowVal(row: DataRow, id: string, sourcePath?: string[] | null): unknown {
  if (sourcePath?.length) return readPath(row, sourcePath);
  if (Object.prototype.hasOwnProperty.call(row, id)) return row[id];
  return undefined;
}
