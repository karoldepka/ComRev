'use client';

import CellEditor from './CellEditor';
import RequiredCheckbox from './RequiredCheckbox';
import { plainText } from '../utils/richText';
import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ApiCustomColumn } from '../types/table';
import FormulaField, { type FormulaFieldChoice } from './FormulaField';
import { columnFormulaError } from '../services/columnFormulas';
import { columnTypesForDataType } from './tree-table/columns';
import { DATA_TYPE_CHOICES, type ColumnDataType } from './AddColumnDialog';
import SearchableSelect from './ui/SearchableSelect';
import { isEscapeForPicker, type PickerItem } from './ItemPicker';
import ClassesField from './ClassesField';
import { MATRIX_VALUE_TYPES, type MatrixValueType } from './tree-table/matrix';

/** Types of columns that hold values, named as when adding one. */
const VALUE_TYPE_CHOICES: { value: ColumnDataType; label: string }[] = [
  ...DATA_TYPE_CHOICES.filter(({ value }) => value !== 'formula' && value !== 'group'),
  { value: 'freeform', label: 'Other (a label of your own)' },
];

export type ColumnPropertiesPayload = {
  source_path: string[] | null;
  title?: string | null;
  /** New description (undefined: unchanged). */
  description?: string;
  /** New formula of a calculated column (undefined: unchanged). */
  expression?: string;
  columnType?: ColumnDataType;
  freeformType?: string;
  matrixValueType?: MatrixValueType;
  /** Reference columns: the classes whose nodes it may hold (undefined: unchanged). */
  refClassIds?: string[];
  /** The classes it is an attribute of (undefined: unchanged); their nodes (and their subclasses') have it. */
  ownerClassIds?: string[];
  /** Whether every node with it should have a value (undefined: unchanged). */
  required?: boolean;
};

type Props = {
  column: ApiCustomColumn;
  /** Fields a calculated column's formula can read. */
  formulaFields: FormulaFieldChoice[];
  /** The classes: what a reference column can be limited to, and what a column can be an attribute of. */
  classes: PickerItem[];
  /** Without it they are only shown. */
  onSave?: (columnId: string, payload: ColumnPropertiesPayload) => void;
  onClose: () => void;
};

function pathToString(path: string[] | null | undefined): string {
  return path?.join('.') ?? '';
}

/** Which choice of the type picker a column's stored types are. */
function dataTypeOf(column: ApiCustomColumn): ColumnDataType {
  const types = column.types ?? [];
  if (column.is_group) return 'group';
  if (types.includes('matrix')) return 'matrix';
  if (types.includes('reference')) return types.includes('array') ? 'reference_multi' : 'reference';
  if (types.includes('file')) return 'file';
  if (types.includes('triangular')) return 'triangular';
  if (types.includes('rating')) return 'rating';
  if (types.includes('tristate')) return 'tristate';
  if (types.includes('timestamptz')) return 'timestamp';
  if (types.includes('boolean')) return 'boolean';
  if (types.includes('numeric') || types.includes('integer')) return 'number';
  return types.length && !['text', 'boolean'].includes(types[0]) ? 'freeform' : 'text';
}

function stringToPath(s: string): string[] | null {
  const trimmed = s.trim();
  if (!trimmed) return null;
  return trimmed.split('.').map((p) => p.trim()).filter(Boolean);
}

export default function ColumnPropertiesDialog({ column, formulaFields, classes, onSave, onClose }: Props) {
  const [titleStr, setTitleStr] = useState(() => column.title ?? '');
  const savedDescription = column.description ?? '';
  const [description, setDescription] = useState(savedDescription);
  // Open when it holds something set (a data path), so nothing set is hidden.
  const [showAdvanced, setShowAdvanced] = useState(() => Boolean(column.source_path?.length));
  const savedFormula = column.expression?.trim() ?? '';
  const isFormula = savedFormula.length > 0;
  const [formula, setFormula] = useState(savedFormula);
  const [pathStr, setPathStr] = useState(() => pathToString(column.source_path));
  const initialType = dataTypeOf(column);
  const [columnType, setColumnType] = useState<ColumnDataType>(initialType);
  const [freeformType, setFreeformType] = useState(() => column.types?.[0] ?? '');
  const savedClassIds = column.ref_class_ids ?? [];
  const [refClassIds, setRefClassIds] = useState<string[]>(savedClassIds);
  const isReference = columnType === 'reference' || columnType === 'reference_multi';
  const classesChanged = isReference && JSON.stringify(refClassIds) !== JSON.stringify(savedClassIds);
  // Which classes have this attribute: shown (and changeable) for a column that belongs to classes.
  const savedOwnerIds = (column.owner_ids ?? []).filter((id) => classes.some((choice) => choice.id === id));
  const [ownerClassIds, setOwnerClassIds] = useState<string[]>(savedOwnerIds);
  const ownersChanged = JSON.stringify([...ownerClassIds].sort()) !== JSON.stringify([...savedOwnerIds].sort());
  const ownersOk = savedOwnerIds.length === 0 || ownerClassIds.length > 0;
  const savedRequired = Boolean(column.required);
  const [required, setRequired] = useState(savedRequired);
  const [matrixValueType, setMatrixValueType] = useState<MatrixValueType>(() => (column.types ?? []).find((t) => ['text','numeric','boolean','rating'].includes(t) && t !== 'matrix') as MatrixValueType ?? 'text');

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isEscapeForPicker(e)) onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  const handleSave = () => {
    onSave?.(column.id, {
      source_path: stringToPath(pathStr),
      title: titleStr !== (column.title ?? '') ? titleStr : undefined,
      description: description.trim() !== savedDescription.trim() ? description.trim() : undefined,
      expression: formula.trim() !== savedFormula ? formula.trim() : undefined,
      columnType: columnType === initialType ? undefined : columnType,
      matrixValueType,
      freeformType: columnType === 'freeform' && freeformType.trim() ? freeformType.trim() : undefined,
      refClassIds: classesChanged ? refClassIds : undefined,
      ownerClassIds: ownersChanged ? ownerClassIds : undefined,
      required: required !== savedRequired ? required : undefined,
    });
    onClose();
  };

  const currentPath = pathToString(column.source_path);
  const formulaOk = !isFormula || (formula.trim().length > 0 && !columnFormulaError(formula));
  const isDirty = (titleStr !== (column.title ?? '') || description.trim() !== savedDescription.trim() || pathStr !== currentPath || formula.trim() !== savedFormula || columnType !== initialType || (columnType === 'freeform' && freeformType !== (column.types?.[0] ?? '')) || classesChanged || ownersChanged || required !== savedRequired) && formulaOk && ownersOk;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Column properties"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Column properties</h2>
        {!onSave && <p className="dialog-context">You can look at them, not change them.</p>}

        <fieldset className="dialog-fields" disabled={!onSave}>
          <label className="dialog-field">
            <span className="dialog-label">Full Name</span>
            {onSave ? (
              <CellEditor
                value={titleStr}
                className="dialog-cell-editor"
                aria-label="Full Name"
                placeholder="Column display name"
                imagesRefused="A column's name can't hold images."
                onInput={(text) => setTitleStr(plainText(text))}
                onCommit={() => { if (isDirty) handleSave(); }}
                onCancel={onClose}
              />
            ) : <input value={plainText(titleStr)} readOnly />}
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
            <div className="dialog-field">
              <span className="dialog-label">Data type</span>
              <SearchableSelect label="Data type" value={columnType} options={VALUE_TYPE_CHOICES} onChange={setColumnType} />
            </div>
          )}

          {columnType === 'freeform' && <label className="dialog-field"><span className="dialog-label">Type label</span><input value={freeformType} onChange={(e) => setFreeformType(e.target.value)} placeholder="e.g. email, ISBN, status code" /></label>}

          {savedOwnerIds.length > 0 && (
            <>
              <ClassesField
                label="Attribute of"
                hint="nodes of these classes (and of their subclasses) have it; others show it greyed"
                classIds={ownerClassIds}
                classes={classes}
                onChange={setOwnerClassIds}
              />
              {!ownersOk && <span className="dialog-hint dialog-error">A column belongs to at least one class.</span>}
            </>
          )}
          {isReference && !isFormula && <ClassesField label="Only nodes of classes" hint="subclasses included; none picked = any node" classIds={refClassIds} classes={classes} onChange={setRefClassIds} />}

          {columnType === 'matrix' && <label className="dialog-field"><span className="dialog-label">Matrix value type</span><select value={matrixValueType} onChange={(e) => setMatrixValueType(e.target.value as MatrixValueType)}>{MATRIX_VALUE_TYPES.map(({ type, label }) => <option key={type} value={type}>{label}</option>)}</select></label>}

          <label className="dialog-field">
            <span className="dialog-label">
              Description
              <span className="dialog-hint"> — optional</span>
            </span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What does this column represent?"
              rows={2}
            />
          </label>

          {!isFormula && columnType !== 'group' && <RequiredCheckbox checked={required} onChange={setRequired} />}
        </fieldset>

        <button type="button" className="dialog-advanced-toggle" onClick={() => setShowAdvanced((shown) => !shown)}>
          {showAdvanced ? '▾' : '▸'} Advanced
        </button>

        {showAdvanced && (
          <label className="dialog-field">
            <span className="dialog-label">Column ID</span>
            <input value={column.id} readOnly className="dialog-input-readonly" onFocus={(e) => e.target.select()} />
          </label>
        )}

        {showAdvanced && !isFormula && (
          <label className="dialog-field">
            <span className="dialog-label">
              Data path
              <span className="dialog-hint"> — dot-separated JSON path in row data, e.g. <code>stars_diff.6h</code></span>
            </span>
            <input
              value={pathStr}
              readOnly={!onSave}
              onChange={(e) => setPathStr(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && isDirty) handleSave(); }}
              placeholder="e.g. stars_diff.6h"
            />
          </label>
        )}

        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>
            {onSave ? 'Cancel' : 'Close'}
          </button>
          {onSave && (
            <button
              type="button"
              className="dialog-btn-primary"
              disabled={!isDirty}
              onClick={handleSave}
            >
              Save
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
