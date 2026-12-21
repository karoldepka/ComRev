'use client';

import { useRef, useState } from 'react';
import SearchField from '../SearchField';
import type { Column } from './columns';
import { attributeInputKind, attributeMatches, attributePlaceholder, yesNoChoices } from './newNodeAttributes';

type Props = {
  /** The new node's attributes (its classes'), in the table's order. */
  attributes: Column[];
  texts: Readonly<Record<string, string>>;
  /** Why a typed text can't be the value, by column id (shown under its box). */
  errors: Readonly<Record<string, string>>;
  onChange: (columnId: string, text: string) => void;
  /** Enter in a box: add the node. */
  onSubmit: () => void;
  /** Escape with nothing to clear: close the dialog. */
  onEscape: () => void;
};

const FIELD_SELECTOR = 'input:not([type="search"]), select';

/**
 * Every attribute of the new node, each with its box, under a search by their names (Enter goes to the first
 * match's box). Blank boxes leave their cells empty.
 */
export default function NewNodeAttributeFields({ attributes, texts, errors, onChange, onSubmit, onEscape }: Props) {
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  if (attributes.length === 0) return null;
  const shown = attributes.filter((column) => attributeMatches(column, query));
  const focusFirst = () => listRef.current?.querySelector<HTMLElement>(FIELD_SELECTOR)?.focus();
  return (
    <section className="dialog-field new-node-attributes" aria-label="Attributes">
      <span className="dialog-label">
        Attributes <span className="dialog-hint">— {attributes.length}, all optional</span>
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
      <div ref={listRef} className="new-node-attribute-list">
        {shown.map((column) => (
          <AttributeField
            key={column.id}
            column={column}
            text={texts[column.id] ?? ''}
            error={errors[column.id]}
            onChange={(text) => onChange(column.id, text)}
            onSubmit={onSubmit}
          />
        ))}
        {shown.length === 0 && <p className="dialog-hint">No attribute matches “{query.trim()}”.</p>}
      </div>
    </section>
  );
}

function AttributeField({ column, text, error, onChange, onSubmit }: {
  column: Column;
  text: string;
  error?: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
}) {
  const errorId = `new-node-attribute-error-${column.id}`;
  const common = {
    'aria-label': column.label,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  };
  return (
    <label className="new-node-attribute">
      <span className="new-node-attribute-name">{column.label}</span>
      {attributeInputKind(column) === 'yes-no' ? (
        <select {...common} value={text} onChange={(e) => onChange(e.target.value)}>
          {yesNoChoices(column).map((choice) => <option key={choice.text} value={choice.text}>{choice.label}</option>)}
        </select>
      ) : (
        <input
          {...common}
          value={text}
          placeholder={attributePlaceholder(column)}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSubmit(); } }}
        />
      )}
      {error && <span id={errorId} className="new-node-attribute-error" role="alert">{error}</span>}
    </label>
  );
}
