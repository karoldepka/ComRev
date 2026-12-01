'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import ItemPicker, { type PickerItem } from './ItemPicker';
import { MATRIX_VALUE_TYPES, type MatrixValueType } from './tree-table/matrix';

// Column ids that are reserved by the built-in table schema.
const BUILTIN_IDS = new Set([
  'id', 'when_created', 'who_created', 'when_last_modified', 'who_last_modified', 'custom_values',
  'full_name', 'fullName',
]);

export type AddColumnPayload = {
  title: string;
  columnType: ColumnDataType;
  /** null → caller generates a nanoid */
  customId: string | null;
  description: string | null;
  expression: string | null;
  /** Target table when the column is a reference. */
  refTableId: string | null;
  /** Reference columns: only rows of these classes (or their subclasses); empty = any row. */
  refClassIds: string[];
  /** Matrix columns: what each X-at-y cell holds. */
  matrixValueType: MatrixValueType;
};

/** 'reference': one row (many-to-one); 'reference_multi': several rows (many-to-many). */
export type ColumnDataType = 'text' | 'number' | 'triangular' | 'rating' | 'reference' | 'reference_multi' | 'matrix' | 'file';


type Props = {
  afterColId: string;
  /** All stable column ids already in use. */
  existingNames: Set<string>;
  /** Tables a reference column can point to. */
  tables: { id: string; title: string }[];
  /** Default target table of a reference column (the table the column is added to). */
  currentTableId: string;
  /** Classes a reference column can be limited to (tree-ordered, as in the class picker). */
  classes: PickerItem[];
  onConfirm: (afterColId: string, payload: AddColumnPayload) => void;
  onClose: () => void;
};

export default function AddColumnDialog({ afterColId, existingNames, tables, currentTableId, classes, onConfirm, onClose }: Props) {
  const [label, setLabel]           = useState('');
  const [columnType, setColumnType] = useState<ColumnDataType>('text');
  const [refTableId, setRefTableId] = useState(currentTableId);
  const [refClassIds, setRefClassIds] = useState<string[]>([]);
  const [matrixValueType, setMatrixValueType] = useState<MatrixValueType>('text');
  const [classPickerAnchor, setClassPickerAnchor] = useState<{ top: number; left: number } | null>(null);
  const [description, setDescription] = useState('');
  const [expression, setExpression] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customId, setCustomId]     = useState('');

  const derivedId = label.trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
  const candidateId = customId.trim() || derivedId;

  const idError: string | null = (() => {
    if (!showAdvanced || !customId.trim()) return null;
    const id = customId.trim();
    if (BUILTIN_IDS.has(id)) return `"${id}" is a built-in reserved column id`;
    if (existingNames.has(id))  return `"${id}" already exists in this table`;
    return null;
  })();

  const isMatrix = columnType === 'matrix';
  /** Reference and matrix columns both choose nodes: from a table, limited to classes. */
  const isReference = columnType === 'reference' || columnType === 'reference_multi' || isMatrix;
  const canSubmit = label.trim().length > 0 && candidateId.length > 0 && !idError && (!isReference || !!refTableId);

  const handleSubmit = () => {
    if (!canSubmit) return;
    onConfirm(afterColId, {
      title: label.trim(),
      columnType,
      customId: customId.trim() || null,
      description: description.trim() || null,
      expression: expression.trim() || null,
      refTableId: isReference ? refTableId : null,
      refClassIds: isReference ? refClassIds : [],
      matrixValueType,
    });
  };

  useEffect(() => {
    // Escape with the class picker open closes only the picker.
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape' && !classPickerAnchor) onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose, classPickerAnchor]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Add column"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="dialog-title">Add column</h2>

        <label className="dialog-field">
          <span className="dialog-label">Title</span>
          <input
            autoFocus
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
            placeholder="e.g. My rating"
          />
        </label>

        <label className="dialog-field">
          <span className="dialog-label">Data type</span>
          <select
            value={columnType}
            onChange={(e) => setColumnType(e.target.value as ColumnDataType)}
          >
            <option value="text">Text</option>
            <option value="number">Number</option>
            <option value="triangular">Estimate: min – most likely – max (triangular distribution)</option>
            <option value="rating">0..5 star rating</option>
            <option value="reference">Reference to one node (many-to-one)</option>
            <option value="reference_multi">References to several nodes (many-to-many)</option>
            <option value="matrix">Matrix: a sub-column per node of chosen classes</option>
            <option value="file">Files (upload; audio gets a player)</option>
          </select>
        </label>

        {isMatrix && (
          <label className="dialog-field">
            <span className="dialog-label">
              Each cell holds
              <span className="dialog-hint"> — the value of the row at that node</span>
            </span>
            <select value={matrixValueType} onChange={(e) => setMatrixValueType(e.target.value as MatrixValueType)}>
              {MATRIX_VALUE_TYPES.map(({ type, label }) => <option key={type} value={type}>{label}</option>)}
            </select>
          </label>
        )}

        {isReference && (
          <label className="dialog-field">
            <span className="dialog-label">{isMatrix ? 'Sub-columns from table' : 'Choices from table'}</span>
            <select value={refTableId} onChange={(e) => setRefTableId(e.target.value)}>
              <option value="" disabled>Pick a table…</option>
              {!tables.some((table) => table.id === currentTableId) && <option value={currentTableId}>This table</option>}
              {tables.map((table) => (
                <option key={table.id} value={table.id}>{table.id === currentTableId ? `${table.title || table.id} (this table)` : table.title || table.id}</option>
              ))}
            </select>
          </label>
        )}

        {isReference && classes.length > 0 && (
          <div className="dialog-field">
            <span className="dialog-label">
              Only nodes of classes
              <span className="dialog-hint"> — subclasses included; none picked = any node</span>
            </span>
            <div className="dialog-class-chips">
              {refClassIds.map((classId) => {
                const cls = classes.find((candidate) => candidate.id === classId);
                return (
                  <span key={classId} className="row-class-chip" style={{ background: cls?.color ?? 'var(--color-primary)' }}>
                    {cls?.label ?? classId}
                    <button
                      type="button"
                      className="dialog-class-chip-remove"
                      aria-label={`Remove ${cls?.label ?? classId}`}
                      onClick={() => setRefClassIds((ids) => ids.filter((id) => id !== classId))}
                    >×</button>
                  </span>
                );
              })}
              <button
                type="button"
                className="dialog-btn-secondary dialog-class-choose"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setClassPickerAnchor({ top: rect.bottom + 4, left: rect.left });
                }}
              >
                {refClassIds.length > 0 ? 'Change…' : 'Choose classes…'}
              </button>
            </div>
          </div>
        )}

        {classPickerAnchor && (
          <ItemPicker
            title="Only nodes of classes"
            items={classes}
            selectedIds={refClassIds}
            anchor={classPickerAnchor}
            onConfirm={(ids) => { setRefClassIds(ids); setClassPickerAnchor(null); }}
            onClose={() => setClassPickerAnchor(null)}
          />
        )}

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

        <label className="dialog-field">
          <span className="dialog-label">
            Expression
            <span className="dialog-hint"> — optional JS, e.g. <code>row.stars * 2</code></span>
          </span>
          <input
            value={expression}
            onChange={(e) => setExpression(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
            placeholder="Leave blank for user-entered values"
          />
        </label>

        <button
          type="button"
          className="dialog-advanced-toggle"
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? '▾' : '▸'} Advanced
        </button>

        {showAdvanced && (
          <label className="dialog-field">
            <span className="dialog-label">
              Column ID
              <span className="dialog-hint"> — default: {derivedId || 'auto-generated'}</span>
            </span>
            <input
              value={customId}
              onChange={(e) => setCustomId(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
              placeholder={derivedId || 'auto-generated nanoid'}
            />
            {idError && <span className="dialog-error">{idError}</span>}
          </label>
        )}

        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="dialog-btn-primary"
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            Add column
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
