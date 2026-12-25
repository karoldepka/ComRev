import type { DataRow } from '../../types/table';
import type { Column } from './columns';

/**
 * Matrix column: one sub-column per node of chosen classes (the "instances"); the cell at row X and
 * instance y holds X's value at y. Values are stored per cell (server table matrix_cells) and arrive on
 * the row as `row[columnId] = {instanceId: value}`, so sub-columns read them through `sourcePath`.
 */
export const MATRIX_TYPE = 'matrix';

export type MatrixValueType = 'text' | 'numeric' | 'rating' | 'boolean';
export const MATRIX_VALUE_TYPES: { type: MatrixValueType; label: string }[] = [
  { type: 'text', label: 'Text' },
  { type: 'numeric', label: 'Number' },
  { type: 'rating', label: '0..5 star rating' },
  { type: 'boolean', label: 'Yes / no checkbox' },
];

/** What a matrix sub-column is: whose value at which instance. */
export type MatrixCell = { columnId: string; instanceId: string; valueType: MatrixValueType };

export function isMatrixTypes(types: string[] | undefined | null): boolean {
  return !!types?.includes(MATRIX_TYPE);
}

export function matrixValueType(types: string[] | undefined | null): MatrixValueType {
  const found = MATRIX_VALUE_TYPES.find(({ type }) => types?.includes(type));
  return found?.type ?? 'text';
}

/** Column metadata for a new matrix column. */
export function matrixColumnTypes(valueType: MatrixValueType): { types: string[]; data_types: string[] } {
  return { types: [MATRIX_TYPE, valueType], data_types: [valueType === 'rating' ? 'numeric' : valueType] };
}

/** Sub-column id: `<column>__<instance>` (the parent__sub convention). */
export const matrixLeafId = (columnId: string, instanceId: string) => `${columnId}__${instanceId}`;

/**
 * Each matrix column becomes a group whose sub-columns are its instances (in their table's manual order);
 * with no instances yet it stays a single read-only column saying so.
 */
export function expandMatrixColumns(
  columns: Column[],
  instancesOf: (column: Column) => DataRow[],
  label: (row: DataRow) => string,
): Column[] {
  return columns.map((column) => {
    if (column.subColumns) return { ...column, subColumns: expandMatrixColumns(column.subColumns, instancesOf, label) };
    if (!isMatrixTypes(column.types)) return column;
    const valueType = matrixValueType(column.types);
    const instances = instancesOf(column);
    if (instances.length === 0) return { ...column, label: `${column.label} (no nodes of its classes yet)`, readOnly: true };
    return {
      ...column,
      subColumns: instances.map((instance) => {
        const instanceId = String(instance['id'] ?? '');
        return {
          id: matrixLeafId(column.id, instanceId),
          label: label(instance),
          width: 110,
          minWidth: 50,
          readOnly: column.readOnly,
          types: [valueType],
          filterType: null,
          sourcePath: [column.id, instanceId],
          matrix: { columnId: column.id, instanceId, valueType },
          attributeLabel: column.label,
          // A required matrix attribute is required at every instance: each of its cells should have a value.
          ...(column.required ? { required: true } : {}),
        };
      }),
    };
  });
}

/** The row with one matrix cell set (null removes it). */
/** The value of one matrix cell (row × instance); undefined when unset. */
export function matrixValueOf(row: DataRow | undefined, cell: MatrixCell): unknown {
  const values = row?.[cell.columnId];
  return values && typeof values === 'object' && !Array.isArray(values) ? (values as Record<string, unknown>)[cell.instanceId] : undefined;
}

export function withMatrixValue(row: DataRow, cell: MatrixCell, value: unknown): DataRow {
  const previous = row[cell.columnId];
  const values = { ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous as Record<string, unknown> : {}) };
  if (value == null) delete values[cell.instanceId];
  else values[cell.instanceId] = value;
  return { ...row, [cell.columnId]: values };
}
