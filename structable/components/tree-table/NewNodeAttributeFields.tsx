'use client';

import { useRef, useState } from 'react';
import ClosestNote from '../ClosestNote';
import SearchField from '../SearchField';
import NodeLabel from '../NodeLabel';
import type { PickerItem } from '../ItemPicker';
import type { Column } from './columns';
import { attributeFieldLabel, attributeInputKind, attributePlaceholder, yesNoChoices } from './newNodeAttributes';
import FileCell from '../FileCell';
import { named, searchList } from '../../utils/listSearch';
import type { FileRef } from '../../services/fileStore';

type Props = {
  /** The new node's attributes (its classes'), in the table's order. */
  attributes: Column[];
  texts: Readonly<Record<string, string>>;
  /** Why a typed text can't be the value, by column id (shown under its box). */
  errors: Readonly<Record<string, string>>;
  onChange: (columnId: string, text: string) => void;
  /** Nodes picked for the reference attributes, by column id. */
  picked: Readonly<Record<string, PickerItem[]>>;
  /** Opens the reference attribute's node picker under its button. */
  onChooseNodes: (columnId: string, anchor: { top: number; left: number }) => void;
  onRemoveNode: (columnId: string, nodeId: string) => void;
  /** Files given for the file attributes, by column id. */
  files: Readonly<Record<string, FileRef[]>>;
  onFilesChange: (columnId: string, files: FileRef[]) => void;
  /** Enter in a box: add the node. */
  onSubmit: () => void;
  /** Escape with nothing to clear: close the dialog. */
  onEscape: () => void;
};

const FIELD_SELECTOR = '.new-node-attribute-input';

/**
 * Every attribute of the new node, each with its box, under a search by their names (Enter goes to the first
 * match's box). Blank boxes leave their cells empty.
 */
export default function NewNodeAttributeFields({
  attributes, texts, errors, onChange, picked, onChooseNodes, onRemoveNode, files, onFilesChange, onSubmit, onEscape,
}: Props) {
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  if (attributes.length === 0) return null;
  const { items: shown, closest } = searchList(attributes, query, (column) => named(attributeFieldLabel(column)));
  const focusFirst = () => listRef.current?.querySelector<HTMLElement>(FIELD_SELECTOR)?.focus();
  return (
    <section className="dialog-field new-node-attributes" aria-label="Attributes">
      <span className="dialog-label">
        Attributes <span className="dialog-hint">— {attributes.length}{attributes.some((column) => column.required) ? ', * required' : ', all optional'}</span>
      </span>
      <SearchField
        value={query}
        onChange={setQuery}
        placeholder="Search attributes…"
        label="Search attributes"
        onSubmit={focusFirst}
        onArrowDown={focusFirst}
        onEscape={onEscape}
      />
      <ClosestNote query={query} closest={closest} />
      <div ref={listRef} className="new-node-attribute-list">
        {shown.map((column) => (attributeInputKind(column) === 'file' ? (
          <div key={column.id} className="new-node-attribute">
            <AttributeName column={column} />
            <FileCell files={files[column.id] ?? []} editable onChange={(given) => onFilesChange(column.id, given)} />
            <AttributeError id={errorIdOf(column)} error={errors[column.id]} />
          </div>
        ) : attributeInputKind(column) === 'reference' ? (
          <ReferenceField
            key={column.id}
            column={column}
            error={errors[column.id]}
            nodes={picked[column.id] ?? []}
            onChoose={(anchor) => onChooseNodes(column.id, anchor)}
            onRemove={(nodeId) => onRemoveNode(column.id, nodeId)}
          />
        ) : (
          <AttributeField
            key={column.id}
            column={column}
            text={texts[column.id] ?? ''}
            error={errors[column.id]}
            onChange={(text) => onChange(column.id, text)}
            onSubmit={onSubmit}
          />
        )))}
        {shown.length === 0 && <p className="dialog-hint">No attribute matches “{query.trim()}”.</p>}
      </div>
    </section>
  );
}

/** The attribute's name, marked when it is required. */
function AttributeName({ column }: { column: Column }) {
  return (
    <span className="new-node-attribute-name">
      {attributeFieldLabel(column)}
      {column.required && <span className="new-node-attribute-required" title="Required" aria-label="(required)"> *</span>}
    </span>
  );
}

/** Says why the attribute's value can't be taken, under its box. */
function AttributeError({ id, error }: { id: string; error?: string }) {
  return error ? <span id={id} className="new-node-attribute-error" role="alert">{error}</span> : null;
}

const errorIdOf = (column: Column) => `new-node-attribute-error-${column.id}`;

/** What a box says to assistive tech: its name, whether it is required (a text box or list), and its error. */
const boxAria = (column: Column, error?: string, isButton = false) => ({
  'aria-label': attributeFieldLabel(column),
  'aria-required': column.required && !isButton ? true : undefined,
  'aria-invalid': error ? true : undefined,
  'aria-describedby': error ? errorIdOf(column) : undefined,
});

function AttributeField({ column, text, error, onChange, onSubmit }: {
  column: Column;
  text: string;
  error?: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
}) {
  const common = boxAria(column, error);
  return (
    <label className="new-node-attribute">
      <AttributeName column={column} />
      {attributeInputKind(column) === 'yes-no' ? (
        <select {...common} className="new-node-attribute-input" value={text} onChange={(e) => onChange(e.target.value)}>
          {yesNoChoices(column).map((choice) => <option key={choice.text} value={choice.text}>{choice.label}</option>)}
        </select>
      ) : (
        <input
          {...common}
          className="new-node-attribute-input"
          value={text}
          placeholder={attributePlaceholder(column)}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSubmit(); } }}
        />
      )}
      <AttributeError id={errorIdOf(column)} error={error} />
    </label>
  );
}

/** A reference attribute: the picked nodes as chips (× removes one), and the button opening the column's picker. */
function ReferenceField({ column, error, nodes, onChoose, onRemove }: {
  column: Column;
  error?: string;
  nodes: PickerItem[];
  onChoose: (anchor: { top: number; left: number }) => void;
  onRemove: (nodeId: string) => void;
}) {
  return (
    <div className="new-node-attribute">
      <AttributeName column={column} />
      <div className="dialog-class-chips">
        {nodes.map((node) => (
          <span key={node.id} className="row-class-chip new-node-reference-chip">
            <NodeLabel title={node.label} richTitle={node.node?.richLabel} badges={node.node?.badges} />
            <button type="button" className="dialog-class-chip-remove" aria-label={`Remove ${node.label}`} onClick={() => onRemove(node.id)}>
              ×
            </button>
          </span>
        ))}
        <button
          type="button"
          className="dialog-btn-secondary dialog-class-choose new-node-attribute-input"
          {...boxAria(column, error, true)}
          title={`Choose ${column.label}`}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            onChoose({ top: rect.bottom + 4, left: rect.left });
          }}
        >
          {nodes.length > 0 ? 'Change…' : 'Choose…'}
        </button>
      </div>
      <AttributeError id={errorIdOf(column)} error={error} />
    </div>
  );
}
