'use client';

import { useCallback, useMemo, useState } from 'react';
import { newId } from '../../utils/ids';
import { Table2 } from 'lucide-react';
import type { DataRow } from '../../types/table';
import { parsePivot, EMPTY_PIVOT, type PivotSetup } from '../../services/pivot';
import { isNumberColumn, isReferenceColumn, isTimestampColumn, CLASSES_COL_ID, FULL_NAME_COL_ID, PARENT_CHILD_FIELD_ID, type Column } from './columns';
import PivotDialog, { type PivotSource } from './PivotDialog';

/** Ids of rows' own words for a cell (names of linked nodes…); its plain value otherwise. */
export type PivotCellReader = (row: DataRow, column: Column) => unknown;

const kindOf = (column: Column): PivotSource['kind'] => (isNumberColumn(column) ? 'number' : isTimestampColumn(column) ? 'date' : 'other');

/** The first pivot of a view: its links or other fields down, the sum of its first number. */
function suggestedPivot(columns: Column[]): PivotSetup {
  const down = columns.find(isReferenceColumn) ?? columns.find((column) => kindOf(column) === 'other' && column.id !== FULL_NAME_COL_ID);
  const number = columns.find(isNumberColumn);
  return {
    ...EMPTY_PIVOT,
    rows: down ? [{ fieldId: down.id }] : [],
    values: number ? [{ fieldId: number.id, aggregate: 'SUM' }] : EMPTY_PIVOT.values,
  };
}

type Props = {
  /** The view's stored pivots, by id (one is shown for now). */
  pivots: Record<string, string> | undefined;
  onChange: (pivotId: string, setup: string) => void;
  columns: Column[];
  rows: DataRow[];
  totalRows: number;
  readCell: PivotCellReader;
  /** 'menu': a labelled menu item (the phone overflow menu) instead of the bar's icon button. */
  variant?: 'icon' | 'menu';
};

/** Opens the view's pivot table. */
export default function PivotButton({ pivots, onChange, columns, rows, totalRows, readCell, variant = 'icon' }: Props) {
  const [open, setOpen] = useState(false);
  const [firstId] = useState(newId);
  const usable = useMemo(() => columns.filter((column) => column.id !== PARENT_CHILD_FIELD_ID && column.id !== CLASSES_COL_ID && !column.matrix), [columns]);
  const sources = useMemo(() => usable.map((column) => ({ id: column.id, label: column.label, kind: kindOf(column) })), [usable]);
  const pivotId = Object.keys(pivots ?? {}).sort()[0] ?? firstId;
  const stored = pivots?.[pivotId];
  const setup = useMemo(() => parsePivot(stored) ?? suggestedPivot(usable), [stored, usable]);
  const read = useCallback((row: DataRow, fieldId: string) => {
    const column = usable.find((candidate) => candidate.id === fieldId);
    return column && readCell(row, column);
  }, [usable, readCell]);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      {variant === 'menu' ? (
        <button type="button" className="table-actions-item" title="Pivot table of the rows" onClick={() => setOpen(true)}>
          <Table2 size={16} aria-hidden />
          <span>Pivot table</span>
        </button>
      ) : (
        <button type="button" className="summary-add table-bar-pivot-button" title="Pivot table of the rows" aria-label="Pivot table" onClick={() => setOpen(true)}>
          <Table2 size={16} />
        </button>
      )}
      {open && (
        <PivotDialog
          setup={setup}
          onChange={(next) => onChange(pivotId, JSON.stringify(next))}
          rows={rows}
          totalRows={totalRows}
          sources={sources}
          read={read}
          onClose={close}
        />
      )}
    </>
  );
}
