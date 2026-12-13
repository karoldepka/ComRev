'use client';

import CellEditor from './CellEditor';
import { plainText } from '../utils/richText';
import DialogCloseButton from './ui/DialogCloseButton';
import { DEFAULT_RATING_MAX, MAX_RATING_MAX } from './RatingStars';
import { idCharsOf, idFromName } from '../utils/ids';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import ItemPicker, { type PickerItem } from './ItemPicker';
import ClassChips from './ClassChips';
import { MATRIX_VALUE_TYPES, type MatrixValueType } from './tree-table/matrix';
import FormulaField, { type FormulaFieldChoice } from './FormulaField';
import { formulaError } from '../services/formula';
import { isGroupColumn, type GroupChoice } from './tree-table/columns';
import type { ApiCustomColumn } from '../types/table';

// Column ids that are reserved by the built-in table schema.
const BUILTIN_IDS = new Set([
  'id', 'when_created', 'who_created', 'when_last_modified', 'who_last_modified', 'custom_values',
  'full_name', 'fullName', 'description', 'modify_count', 'classes', 'parent_child',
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
  /** Group columns: existing custom columns to place under this header. */
  groupColumnIds: string[];
  /** Existing group to place a newly created value column under. */
  parentGroupId: string | null;
  /** Rating columns: how many stars (0..N). */
  ratingMax: number;
  /** Where the column belongs: a class (an attribute, shown in every view of it) or only this view. */
  ownerId: string;
};

/** A place a new column can belong to: a class of the view, or the view alone. */
export type ColumnOwnerChoice = { id: string; label: string; isClass: boolean };

/** 'reference': one row (many-to-one); 'reference_multi': several rows (many-to-many). */
/** 'formula': calculated from other fields of the row (services/formula.ts); not editable. */
/** 'tristate': yes / no / not set; 'timestamp': a date and time. */
export type ColumnDataType = 'text' | 'number' | 'boolean' | 'tristate' | 'timestamp' | 'triangular' | 'rating' | 'reference' | 'reference_multi' | 'matrix' | 'file' | 'formula' | 'freeform' | 'group';


type Props = {
  afterColId: string;
  /** All stable column ids already in use. */
  existingNames: Set<string>;
  /** Existing custom columns that can be grouped. */
  existingColumns: ApiCustomColumn[];
  /** Group columns the new column can go under, named as on screen. */
  groupChoices: GroupChoice[];
  /** Group chosen at first (Add child on a group column); ignored unless it is one of `groupChoices`. */
  initialGroupId?: string | null;
  /** Tables a reference column can point to. */
  tables: { id: string; title: string }[];
  /** Default target table of a reference column (the table the column is added to). */
  currentTableId: string;
  /** Classes a reference column can be limited to (tree-ordered, as in the class picker). */
  classes: PickerItem[];
  /** Fields a formula can read: this table's columns, by name. */
  formulaFields: FormulaFieldChoice[];
  /** Where the column can belong (the first is the default); one choice = no picker, only a note. */
  ownerChoices: ColumnOwnerChoice[];
  onConfirm: (afterColId: string, payload: AddColumnPayload) => void;
  onClose: () => void;
};

export default function AddColumnDialog({ afterColId, existingNames, existingColumns, groupChoices, initialGroupId, tables, currentTableId, classes, formulaFields, ownerChoices, onConfirm, onClose }: Props) {
  const [label, setLabel]           = useState('');
  const [ownerId, setOwnerId]       = useState(ownerChoices[0]?.id ?? currentTableId);
  const [columnType, setColumnType] = useState<ColumnDataType>('text');
  const [refTableId, setRefTableId] = useState(currentTableId);
  const [refClassIds, setRefClassIds] = useState<string[]>([]);
  const [matrixValueType, setMatrixValueType] = useState<MatrixValueType>('text');
  const [classPickerAnchor, setClassPickerAnchor] = useState<{ top: number; left: number } | null>(null);
  const [description, setDescription] = useState('');
  const [expression, setExpression] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customId, setCustomId]     = useState('');
  const [groupColumnIds, setGroupColumnIds] = useState<string[]>([]);
  const [groupSearch, setGroupSearch] = useState('');
  const [parentGroupId, setParentGroupId] = useState(
    () => (initialGroupId && groupChoices.some((choice) => choice.id === initialGroupId) ? initialGroupId : ''),
  );
  const [ratingMax, setRatingMax] = useState(String(DEFAULT_RATING_MAX));
  const ratingMaxValue = Number(ratingMax);
  const ratingMaxOk = Number.isInteger(ratingMaxValue) && ratingMaxValue >= 1 && ratingMaxValue <= MAX_RATING_MAX;

  const derivedId = idFromName(label);

  const idError: string | null = (() => {
    if (!showAdvanced || !customId.trim()) return null;
    const id = customId.trim();
    if (BUILTIN_IDS.has(id)) return `"${id}" is a built-in reserved column id`;
    if (existingNames.has(id))  return `"${id}" already exists in this table`;
    return null;
  })();

  const isMatrix = columnType === 'matrix';
  const isGroup = columnType === 'group';
  /** Reference and matrix columns both choose nodes: from a table, limited to classes. */
  const isReference = columnType === 'reference' || columnType === 'reference_multi' || isMatrix;
  const isFormula = columnType === 'formula';
  const formulaOk = !isFormula || (expression.trim().length > 0 && !formulaError(expression));
  const groupableColumns = existingColumns.filter((column) => (
    !isGroupColumn(column, existingColumns)
    && !BUILTIN_IDS.has(column.id)
    && `${column.title ?? ''} ${column.id}`.toLowerCase().includes(groupSearch.trim().toLowerCase())
  ));
  const canSubmit = label.trim().length > 0 && !idError && (!isReference || !!refTableId) && formulaOk && (columnType !== 'rating' || ratingMaxOk);

  const handleSubmit = () => {
    if (!canSubmit) return;
    onConfirm(afterColId, {
      title: label.trim(),
      columnType,
      customId: customId.trim() || null,
      description: description.trim() || null,
      expression: isFormula ? expression.trim() : null,
      refTableId: isReference ? refTableId : null,
      refClassIds: isReference ? refClassIds : [],
      matrixValueType,
      groupColumnIds: isGroup ? groupColumnIds : [],
      parentGroupId: !isGroup && parentGroupId ? parentGroupId : null,
      ratingMax: ratingMaxOk ? ratingMaxValue : DEFAULT_RATING_MAX,
      ownerId,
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
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Add column</h2>

        <label className="dialog-field">
          <span className="dialog-label">Full Name</span>
          <CellEditor
            value={label}
            className="dialog-cell-editor"
            aria-label="Full Name"
            placeholder="e.g. My rating"
            imagesRefused="A column's name can't hold images."
            onInput={(text) => setLabel(plainText(text))}
            onCommit={() => { if (canSubmit) handleSubmit(); }}
            onCancel={onClose}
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
            <option value="boolean">Yes / no (checkbox)</option>
            <option value="tristate">Yes / no / not set (three-state checkbox)</option>
            <option value="timestamp">Date and time (timestamp)</option>
            <option value="triangular">Estimate: min – most likely – max (triangular distribution)</option>
            <option value="rating">Star rating (0..N stars)</option>
            <option value="reference">Reference to one node (many-to-one)</option>
            <option value="reference_multi">References to several nodes (many-to-many)</option>
            <option value="matrix">Matrix: a sub-column per node of chosen classes</option>
            <option value="file">Files (upload; audio gets a player)</option>
            <option value="formula">Calculated (formula of other fields)</option>
            <option value="group">Group (header only; groups other columns)</option>
          </select>
        </label>

        <ColumnOwnerField choices={ownerChoices} value={ownerId} onChange={setOwnerId} />

        {columnType === 'rating' && (
          <label className="dialog-field">
            <span className="dialog-label">Stars (N)</span>
            <input
              type="number"
              min={1}
              max={MAX_RATING_MAX}
              step={1}
              value={ratingMax}
              onChange={(e) => setRatingMax(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
            />
            {!ratingMaxOk && <span className="dialog-error">A whole number from 1 to {MAX_RATING_MAX}</span>}
          </label>
        )}

        {!isGroup && groupChoices.length > 0 && (
          <label className="dialog-field">
            <span className="dialog-label">
              Group under
              <span className="dialog-hint"> — optional</span>
            </span>
            <select value={parentGroupId} onChange={(event) => setParentGroupId(event.target.value)}>
              <option value="">No group</option>
              {groupChoices.map((choice) => (
                <option key={choice.id} value={choice.id}>{choice.label}</option>
              ))}
            </select>
          </label>
        )}

        {isGroup && (
          <div className="dialog-field">
            <span className="dialog-label">Columns in this group</span>
            <span className="dialog-hint"> — optional. Groups cannot contain other groups.</span>
            <input
              type="search"
              aria-label="Search columns to group"
              value={groupSearch}
              onChange={(event) => setGroupSearch(event.target.value)}
              placeholder="Search columns…"
            />
            <div style={{ maxHeight: '12rem', overflowY: 'auto' }}>
              {groupableColumns.length === 0 && <span className="dialog-hint">No matching custom columns.</span>}
              {groupableColumns.map((column) => {
                const title = column.title?.trim() || column.id.replace(/_/g, ' ');
                return (
                  <label key={column.id} className="dialog-field">
                    <input
                      type="checkbox"
                      checked={groupColumnIds.includes(column.id)}
                      onChange={(event) => setGroupColumnIds((ids) => (
                        event.target.checked
                          ? [...ids, column.id]
                          : ids.filter((id) => id !== column.id)
                      ))}
                    />
                    <span>{title} <code>{column.id}</code></span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {isFormula && (
          <FormulaField
            value={expression}
            onChange={setExpression}
            fields={formulaFields}
            onSubmit={() => { if (canSubmit) handleSubmit(); }}
          />
        )}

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

        {isReference && (
          <div className="dialog-field">
            <span className="dialog-label">
              Only nodes of classes
              <span className="dialog-hint"> — subclasses included; none picked = any node</span>
            </span>
            <ClassChips
              classIds={refClassIds}
              classChoices={classes}
              onRemove={(classId) => setRefClassIds((ids) => ids.filter((id) => id !== classId))}
              onChoose={setClassPickerAnchor}
            />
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
              <span className="dialog-hint"> — optional; empty = a random id</span>
            </span>
            <input
              value={customId}
              onChange={(e) => setCustomId(idCharsOf(e.target.value))}
              onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
              placeholder={derivedId ? `e.g. ${derivedId}` : 'a random id'}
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

/** Where the new column belongs: a picker when the view offers a choice, else a note naming the class. */
function ColumnOwnerField({ choices, value, onChange }: { choices: ColumnOwnerChoice[]; value: string; onChange: (id: string) => void }) {
  if (choices.length === 0) return null;
  if (choices.length === 1) {
    return choices[0].isClass ? <p className="dialog-hint">Becomes an attribute of class “{choices[0].label}”, shown in every view of it.</p> : null;
  }
  return (
    <label className="dialog-field">
      <span className="dialog-label">Belongs to</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.isClass ? `Class “${choice.label}” (an attribute, in every view of it)` : choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}
