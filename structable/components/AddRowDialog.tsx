'use client';

import CellEditor from './CellEditor';
import { plainText } from '../utils/richText';
import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { newId } from '../utils/ids';
import { useSimilarRows } from '../hooks/useSimilarRows';
import { useUnloadWarning } from '../hooks/useUnloadWarning';
import type { SyncClient } from '../services/syncClient';
import type { DataRow } from '../types/table';
import ItemPicker, { type PickerItem, type ReferencePickerSetup } from './ItemPicker';
import ClassChips from './ClassChips';
import ItemLink from './ItemLink';
import type { ClassBadge } from './tree-table/classBadges';
import { rowTitle } from './tree-table/search';
import { isReferenceColumn, type Column } from './tree-table/columns';
import NewNodeAttributeFields from './tree-table/NewNodeAttributeFields';
import { attributeValues, type MatrixAttributeValue } from './tree-table/newNodeAttributes';
import type { FileRef } from '../services/fileStore';

export type AddRowPayload = {
  id: string;
  title: string;
  /** Chosen in the "Add under" dropdown (null = top level); absent when the dialog offers no choice. */
  parentId?: string | null;
  /** Classes the new node gets (chosen in the dialog); absent when the dialog offers no class choice. */
  classIds?: string[];
  /** Values typed or picked for its attributes, by column id (blank ones left out). */
  values?: Record<string, unknown>;
  /** Matrix cells given for its matrix attributes (stored apart from the node's own cells). */
  matrixValues?: MatrixAttributeValue[];
  /** Nodes made in a reference attribute's picker (and still picked): to be made before the new node refers to them. */
  newReferencedItems?: { refTableId: string; item: PickerItem }[];
  /** Whether to focus and scroll to the new node after creation. */
  goToLocationAfterCreating?: boolean;
};

/** A node the new row can go under; id null = the virtual root (top level of the table). */
export type ParentChoice = { id: string | null; label: string };

type Props = {
  onConfirm: (payload: AddRowPayload) => void;
  onClose: () => void;
  parentRows?: DataRow[];
  /** "Add under" options, the first preselected (the current view root, then its ancestors). */
  parentChoices?: ParentChoice[];
  /** Used to warn about existing rows with a similar Full Name. */
  api: SyncClient | null;
  tableId: string;
  /** Classes the new node may get; absent: no class choice (e.g. the tables registry). */
  classChoices?: PickerItem[];
  /** Classes preselected for a new node under these parents (none: at the top level). */
  defaultClassIds?: (parentIds: string[]) => string[];
  /** Why a node of this name and classes may not be under these parents, in words; null: it may. */
  whyNotUnder?: (parentIds: string[], title: string, classIds: string[]) => string | null;
  /** Class icons of an existing row (shown on the links to similar rows). */
  badgesOf?: (row: DataRow) => ClassBadge[];
  /** The attributes a new node of these classes has (their values can be typed in here); absent: none asked. */
  attributesFor?: (classIds: string[]) => Column[];
  /** A reference attribute's picker, as its cells have it. */
  referencePicker?: (column: Column & { refTableId: string }) => ReferencePickerSetup;
  /** The name to start from (what was searched for); empty by default. */
  initialName?: string;
};

function titleToId(t: string): string {
  return plainText(t).trim().replace(/\s+/g, '_');
}

export default function AddRowDialog({
  onConfirm, onClose, parentRows = [], parentChoices, api, tableId, classChoices, defaultClassIds, whyNotUnder, badgesOf, attributesFor, referencePicker,
  initialName = '',
}: Props) {
  const [parentChoiceIndex, setParentChoiceIndex] = useState(0);
  const [title, setTitle]         = useState(initialName);
  const [attributeTexts, setAttributeTexts] = useState<Record<string, string>>({});
  const [attributeErrors, setAttributeErrors] = useState<Record<string, string>>({});
  const [pickedNodes, setPickedNodes] = useState<Record<string, PickerItem[]>>({});
  const [attributeFiles, setAttributeFiles] = useState<Record<string, FileRef[]>>({});
  const [nodePick, setNodePick] = useState<{ column: Column & { refTableId: string }; anchor: { top: number; left: number } } | null>(null);
  const nodePickSetup = nodePick && referencePicker ? referencePicker(nodePick.column) : null;
  useUnloadWarning(plainText(title).trim() !== '' || Object.values(attributeTexts).some((text) => text.trim() !== '')
    || Object.values(pickedNodes).some((nodes) => nodes.length > 0)
    || Object.values(attributeFiles).some((files) => files.length > 0));
  const similarRows = useSimilarRows(api, tableId, plainText(title));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customId, setCustomId]   = useState('');
  const [idEdited, setIdEdited]   = useState(false);
  const [goToLocationAfterCreating, setGoToLocationAfterCreating] = useState(true);

  const chosenParent = parentChoices?.[parentChoiceIndex];
  const parentIds = chosenParent ? (chosenParent.id ? [chosenParent.id] : []) : parentRows.map((row) => String(row['id'] ?? ''));
  const isChild = parentIds.length > 0;
  const headingText = isChild ? 'Add child row' : 'Add row';
  const submitText = isChild ? 'Add child' : 'Add row';
  // Untouched (null), the classes follow the default for where the node goes (top level or child).
  const [chosenClassIds, setChosenClassIds] = useState<string[] | null>(null);
  const classIds = chosenClassIds ?? defaultClassIds?.(parentIds) ?? [];
  const classKey = classIds.join('|');
  const notHere = whyNotUnder?.(parentIds, plainText(title), classIds) ?? null;
  const canSubmit = plainText(title).trim().length > 0 && notHere === null;
  // Keyed by the classes' ids: `classIds` is a new array each render.
  const attributes = useMemo(() => attributesFor?.(classKey ? classKey.split('|') : []) ?? [], [attributesFor, classKey]);
  const dialogRef = useRef<HTMLDivElement>(null);
  // A top-level node without any of the table's classes is not listed here: say so before it "disappears".
  const viewClassIds = defaultClassIds?.([]) ?? [];
  const hiddenFromView = !isChild && viewClassIds.length > 0 && !viewClassIds.some((id) => classIds.includes(id));
  const [classPickerAnchor, setClassPickerAnchor] = useState<{ top: number; left: number } | null>(null);
  const classButtonRef = useRef<HTMLButtonElement>(null);
  const parentSummary = isChild
    ? `Add child of ${parentRows.map(rowTitle).join(', ')}`
    : null;

  const handleTitleChange = (v: string) => {
    setTitle(v);
    if (showAdvanced && !idEdited) setCustomId(titleToId(v));
  };

  const handleAdvancedToggle = () => {
    setShowAdvanced((v) => {
      if (!v && !idEdited) setCustomId(titleToId(title));
      return !v;
    });
  };

  const handleIdChange = (v: string) => {
    setCustomId(v.replace(/\s/g, '_'));
    setIdEdited(true);
  };

  const handleAttributeChange = (columnId: string, text: string) => {
    setAttributeTexts((previous) => ({ ...previous, [columnId]: text }));
    setAttributeErrors(({ [columnId]: _fixed, ...others }) => others);
  };

  const handleChooseNodes = (columnId: string, anchor: { top: number; left: number }) => {
    const column = attributes.find((candidate) => candidate.id === columnId);
    if (column && isReferenceColumn(column)) setNodePick({ column, anchor });
  };

  /** Back to the attribute's button. */
  const closeNodePick = () => {
    const label = nodePick?.column.label;
    setNodePick(null);
    if (label) dialogRef.current?.querySelector<HTMLElement>(`button[aria-label="${CSS.escape(label)}"]`)?.focus();
  };

  const handleNodesPicked = (columnId: string, pickedIds: string[], newItems: PickerItem[], offered: PickerItem[]) => {
    const known = new Map([...(pickedNodes[columnId] ?? []), ...offered, ...newItems].map((item) => [item.id, item]));
    setPickedNodes((previous) => ({ ...previous, [columnId]: pickedIds.flatMap((id) => known.get(id) ?? []) }));
    setAttributeErrors(({ [columnId]: _answered, ...others }) => others);
  };

  /** The nodes made in the pickers that the new node refers to (made first, so the links point somewhere). */
  const newReferencedItems = (values: Record<string, unknown>) => attributes.flatMap((column) => (
    isReferenceColumn(column) && column.id in values
      ? (pickedNodes[column.id] ?? []).filter((node) => node.newClassId).map((item) => ({ refTableId: column.refTableId, item }))
      : []
  ));

  const handleRemoveNode = (columnId: string, nodeId: string) =>
    setPickedNodes((previous) => ({ ...previous, [columnId]: (previous[columnId] ?? []).filter((node) => node.id !== nodeId) }));

  const handleSubmit = () => {
    if (!canSubmit) return;
    // A value that can't be read keeps the dialog open, its box marked (nothing typed is dropped silently).
    const pickedIds = Object.fromEntries(Object.entries(pickedNodes).map(([columnId, nodes]) => [columnId, nodes.map((node) => node.id)]));
    const isMultiple = (column: Column) => isReferenceColumn(column) && referencePicker?.(column).single === false;
    const { values, errors, matrixValues } = attributeValues(attributes, attributeTexts, pickedIds, isMultiple, attributeFiles);
    if (Object.keys(errors).length > 0) {
      setAttributeErrors(errors);
      window.setTimeout(() => dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
      return;
    }
    onConfirm({
      id: customId.trim() || newId(),
      title: title.trim(),
      ...(Object.keys(values).length > 0 ? { values } : {}),
      ...(matrixValues.length > 0 ? { matrixValues } : {}),
      newReferencedItems: newReferencedItems(values),
      ...(chosenParent ? { parentId: chosenParent.id } : {}),
      ...(classChoices ? { classIds } : {}),
      goToLocationAfterCreating,
    });
  };

  useEffect(() => {
    // Escape in a picker closes only the picker (it listens itself).
    if (classPickerAnchor || nodePick) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose, classPickerAnchor, nodePick]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={headingText}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">{headingText}</h2>
        {parentSummary && !parentChoices && <p className="dialog-context">{parentSummary}</p>}

        {parentChoices && parentChoices.length > 0 && (
          <label className="dialog-field">
            <span className="dialog-label">Add under</span>
            <select value={parentChoiceIndex} onChange={(e) => setParentChoiceIndex(Number(e.target.value))}>
              {parentChoices.map((choice, index) => (
                <option key={choice.id ?? '__top_level__'} value={index}>{choice.label}</option>
              ))}
            </select>
          </label>
        )}

        <div className="dialog-field">
          <span className="dialog-label">Full Name</span>
          <CellEditor
            value={title}
            className="dialog-cell-editor"
            aria-label="Full Name"
            placeholder="e.g. My project"
            onInput={handleTitleChange}
            onCommit={() => { if (canSubmit) handleSubmit(); }}
            onCancel={onClose}
          />
        </div>

        {classChoices && (
          <div className="dialog-field">
            <span className="dialog-label">Classes</span>
            <ClassChips
              classIds={classIds}
              classChoices={classChoices}
              buttonRef={classButtonRef}
              onRemove={(classId) => setChosenClassIds(classIds.filter((id) => id !== classId))}
              onChoose={setClassPickerAnchor}
            />
          </div>
        )}
        {classChoices && hiddenFromView && (
          <p className="dialog-hint" role="status">Without one of this table&apos;s classes, the new node won&apos;t be listed in this table.</p>
        )}
        {notHere && <p className="dialog-hint dialog-hint--refused" role="alert">{notHere}</p>}

        <NewNodeAttributeFields
          attributes={attributes}
          texts={attributeTexts}
          errors={attributeErrors}
          onChange={handleAttributeChange}
          picked={pickedNodes}
          onChooseNodes={handleChooseNodes}
          onRemoveNode={handleRemoveNode}
          files={attributeFiles}
          onFilesChange={(columnId, files) => {
            setAttributeFiles((previous) => ({ ...previous, [columnId]: files }));
            if (files.length > 0) setAttributeErrors(({ [columnId]: _answered, ...others }) => others);
          }}
          onSubmit={handleSubmit}
          onEscape={onClose}
        />

        {similarRows.length > 0 && (
          <div className="dialog-similar-rows" role="status">
            <span className="dialog-similar-rows-title">
              {similarRows.some((similar) => similar.sameName) ? 'A row with this name already exists:' : 'Similar rows already exist:'}
            </span>
            <ul>
              {similarRows.map((similar) => (
                <li key={String(similar.row['id'] ?? similar.title)} className={similar.sameName ? 'same-name' : undefined}>
                  <ItemLink
                    tableId={tableId}
                    rowId={String(similar.row['id'] ?? '')}
                    title={similar.title}
                    badges={badgesOf?.(similar.row)}
                    onNavigate={onClose}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}

        <label className="flex cursor-pointer items-center gap-2 text-sm text-app-fg">
          <input
            type="checkbox"
            className="h-4 w-4 flex-shrink-0"
            checked={goToLocationAfterCreating}
            onChange={(event) => setGoToLocationAfterCreating(event.target.checked)}
          />
          <span>Go to its location after creating</span>
        </label>

        <button
          type="button"
          className="dialog-advanced-toggle"
          onClick={handleAdvancedToggle}
        >
          {showAdvanced ? '▾' : '▸'} Advanced
        </button>

        {showAdvanced && (
          <label className="dialog-field">
            <span className="dialog-label">
              Row ID
              <span className="dialog-hint"> — default: auto-generated</span>
            </span>
            <input
              value={customId}
              onChange={(e) => handleIdChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && canSubmit) handleSubmit(); }}
              placeholder="auto-generated nanoid"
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
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            {submitText}
          </button>
        </div>
      </div>
      {nodePick && nodePickSetup && (
        // Outside .dialog, as the class picker.
        <div onMouseDown={(e) => e.stopPropagation()}>
          <ItemPicker
            {...nodePickSetup}
            // Made here before: offered again (they exist only in this dialog until it adds the node).
            items={[...nodePickSetup.items, ...(pickedNodes[nodePick.column.id] ?? []).filter((node) => node.newClassId)]}
            selectedIds={(pickedNodes[nodePick.column.id] ?? []).map((node) => node.id)}
            anchor={nodePick.anchor}
            onConfirm={(ids, newItems) => { handleNodesPicked(nodePick.column.id, ids, newItems, nodePickSetup.items); closeNodePick(); }}
            onClose={closeNodePick}
          />
        </div>
      )}
      {classPickerAnchor && classChoices && (
        // Outside .dialog: its backdrop blur would make it the containing block of the fixed picker.
        <div onMouseDown={(e) => e.stopPropagation()}>
          <ItemPicker
            items={classChoices}
            selectedIds={classIds}
            anchor={classPickerAnchor}
            title="Classes"
            onConfirm={(ids) => { setChosenClassIds(ids); setClassPickerAnchor(null); classButtonRef.current?.focus(); }}
            onClose={() => { setClassPickerAnchor(null); classButtonRef.current?.focus(); }}
          />
        </div>
      )}
    </div>,
    document.body,
  );
}

