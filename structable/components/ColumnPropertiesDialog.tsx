'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ApiCustomColumn } from '../types/table';
import FormulaField, { type FormulaFieldChoice } from './FormulaField';
import { formulaError } from '../services/formula';
import { columnTypesForDataType } from './tree-table/columns';
import type { ColumnDataType } from './AddColumnDialog';
import { MATRIX_VALUE_TYPES, type MatrixValueType } from './tree-table/matrix';

export type ColumnPropertiesPayload = {
  source_path: string[] | null;
  title?: string | null;
  /** New formula of a calculated column (undefined: unchanged). */
  expression?: string;
  columnType?: ColumnDataType;
  freeformType?: string;
  matrixValueType?: MatrixValueType;
};

type Props = {
  column: ApiCustomColumn;
  /** Fields a calculated column's formula can read. */
  formulaFields: FormulaFieldChoice[];
  onSave: (columnId: string, payload: ColumnPropertiesPayload) => void;
  onClose: () => void;
};

function pathToString(path: string[] | null | undefined): string {
  return path?.join('.') ?? '';
}

function stringToPath(s: string): string[] | null {
  const trimmed = s.trim();
  if (!trimmed) return null;
  return trimmed.split('.').map((p) => p.trim()).filter(Boolean);
}

export default function ColumnPropertiesDialog({ column, formulaFields, onSave, onClose }: Props) {
  const [titleStr, setTitleStr] = useState(() => column.title ?? '');
  const savedFormula = column.expression?.trim() ?? '';
  const isFormula = savedFormula.length > 0;
  const [formula, setFormula] = useState(savedFormula);
  const [pathStr, setPathStr] = useState(() => pathToString(column.source_path));
  const [columnType, setColumnType] = useState<ColumnDataType>(() => {
    const types = column.types ?? [];
    if (types.includes('matrix')) return 'matrix';
    if (types.includes('reference')) return types.includes('array') ? 'reference_multi' : 'reference';
    if (types.includes('file')) return 'file';
    if (types.includes('triangular')) return 'triangular';
    if (types.includes('rating')) return 'rating';
    if (types.includes('numeric') || types.includes('integer')) return 'number';
    return types.length && !['text', 'numeric', 'integer', 'boolean'].includes(types[0]) ? 'freeform' : 'text';
  });
  const [freeformType, setFreeformType] = useState(() => column.types?.[0] ?? '');
  const [matrixValueType, setMatrixValueType] = useState<MatrixValueType>(() => (column.types ?? []).find((t) => ['text','numeric','boolean','rating'].includes(t) && t !== 'matrix') as MatrixValueType ?? 'text');

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  const handleSave = () => {
    onSave(column.id, {
      source_path: stringToPath(pathStr),
      title: titleStr !== (column.title ?? '') ? titleStr : undefined,
      expression: formula.trim() !== savedFormula ? formula.trim() : undefined,
      columnType: columnType === initialType ? undefined : columnType,
      matrixValueType,
      freeformType: columnType === 'freeform' && freeformType.trim() ? freeformType.trim() : undefined,
    });
    onClose();
  };

  const currentPath = pathToString(column.source_path);
  const formulaOk = !isFormula || (formula.trim().length > 0 && !formulaError(formula));
  const initialType = column.types?.includes('matrix') ? 'matrix' : column.types?.includes('reference') ? (column.types.includes('array') ? 'reference_multi' : 'reference') : column.types?.includes('file') ? 'file' : column.types?.includes('triangular') ? 'triangular' : column.types?.includes('rating') ? 'rating' : (column.types?.includes('numeric') || column.types?.includes('integer')) ? 'number' : column.types?.[0] && !['text', 'boolean'].includes(column.types[0]) ? 'freeform' : 'text';
  const isDirty = (titleStr !== (column.title ?? '') || pathStr !== currentPath || formula.trim() !== savedFormula || columnType !== initialType || (columnType === 'freeform' && freeformType !== (column.types?.[0] ?? ''))) && formulaOk;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Column properties"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="dialog-title">Column properties</h2>

        <label className="dialog-field">
          <span className="dialog-label">Column ID</span>
          <input
            value={column.id}
            readOnly
            className="dialog-input-readonly"
            onFocus={(e) => e.target.select()}
          />
        </label>

        <label className="dialog-field">
          <span className="dialog-label">Title</span>
          <input
            autoFocus
            value={titleStr}
            onChange={(e) => setTitleStr(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && isDirty) handleSave(); }}
            placeholder="Column display name"
          />
        </label>

        {isFormula && (
          <FormulaField
            value={formula}
            onChange={setFormula}
            fields={formulaFields.filter((field) => field.id !== column.id)}
            onSubmit={() => { if (isDirty) handleSave(); }}
          />
        )}

        {!isFormula && (
          <label className="dialog-field">
            <span className="dialog-label">Column type</span>
            <select value={columnType} onChange={(e) => setColumnType(e.target.value as ColumnDataType)}>
              {(['text', 'number', 'rating', 'triangular', 'reference', 'reference_multi', 'file', 'freeform'] as ColumnDataType[]).map((type) => <option key={type} value={type}>{type.replace('_', ' ')}</option>)}
            </select>
          </label>
        )}

        {columnType === 'freeform' && <label className="dialog-field"><span className="dialog-label">Type label</span><input value={freeformType} onChange={(e) => setFreeformType(e.target.value)} placeholder="e.g. email, ISBN, status code" /></label>}

        {columnType === 'matrix' && <label className="dialog-field"><span className="dialog-label">Matrix value type</span><select value={matrixValueType} onChange={(e) => setMatrixValueType(e.target.value as MatrixValueType)}>{MATRIX_VALUE_TYPES.map(({ type, label }) => <option key={type} value={type}>{label}</option>)}</select></label>}

        {!isFormula && (
          <label className="dialog-field">
            <span className="dialog-label">
              Data path
              <span className="dialog-hint"> — dot-separated JSON path in row data, e.g. <code>stars_diff.6h</code></span>
            </span>
            <input
              value={pathStr}
              onChange={(e) => setPathStr(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && isDirty) handleSave(); }}
              placeholder="e.g. stars_diff.6h"
            />
          </label>
        )}

        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="dialog-btn-primary"
            disabled={!isDirty}
            onClick={handleSave}
          >
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
