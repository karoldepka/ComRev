'use client';

import { useRef, useState } from 'react';
import { FORMULA_FUNCTIONS, formulaFieldRef } from '../services/formula';
import { columnFormulaError, compileColumnFormula } from '../services/columnFormulas';
import { actionNamed } from './actionKeywords';
import { searchList } from '../utils/listSearch';
import SearchFilterPopup, { type SearchFilterItemProps } from './SearchFilterPopup';

export type FormulaFieldChoice = { id: string; label: string };

function FormulaFieldItem({ item }: SearchFilterItemProps<FormulaFieldChoice>) {
  return <span className="formula-field-chip" title={formulaFieldRef(item.id)}>{item.label}</span>;
}

type Props = {
  value: string;
  onChange: (value: string) => void;
  /** Fields the formula can read, by name (inserted as `_.id`). */
  fields: FormulaFieldChoice[];
  onSubmit?: () => void;
  autoFocus?: boolean;
};

/** More fields than this get a search box. */
const SEARCH_FROM = 6;

/** Formula input of a calculated column: what is wrong with it as it is typed, and its fields to insert by name. */
export default function FormulaField({ value, onChange, fields, onSubmit, autoFocus }: Props) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState('');
  const error = value.trim() ? columnFormulaError(value) : null;
  const unknownIds = unknownFieldIds(value, fields);
  const { items: shown, closest } = searchList(fields, query, (field) => actionNamed(field.label, field.id));

  /** Puts the field's reference where the cursor is (or at the end) and keeps typing there. */
  const insertField = (field: FormulaFieldChoice) => {
    const input = inputRef.current;
    const ref = formulaFieldRef(field.id);
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + ref + value.slice(end));
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + ref.length, start + ref.length);
    });
  };

  return (
    <div className="dialog-field">
      <span className="dialog-label">
        Formula
        <span className="dialog-hint"> — e.g. <code>_.price * _.count</code>, <code>round(_.a / _.b, 2)</code>, <code>_.done ? &quot;✓&quot; : &quot;&quot;</code>, <code>SUM(children.hours)</code></span>
      </span>
      <textarea
        ref={inputRef}
        autoFocus={autoFocus}
        value={value}
        rows={2}
        spellCheck={false}
        aria-label="Formula"
        aria-invalid={Boolean(error)}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && onSubmit) { e.preventDefault(); onSubmit(); } }}
        placeholder="_.some_field + _.other_field"
        className="formula-input"
      />
      {error && <span className="dialog-error">{error}</span>}
      {!error && unknownIds.length > 0 && (
        <span className="dialog-error">No column {unknownIds.map((id) => `"${id}"`).join(', ')} in this table (empty on every row)</span>
      )}
      {fields.length > 0 && (
        <div className="formula-fields">
          <span className="dialog-hint">Insert a field:</span>
          {fields.length >= SEARCH_FROM && (
            <SearchFilterPopup
              query={query}
              onQueryChange={setQuery}
              placeholder="Find a field…"
              label="Find a field to insert"
              items={shown}
              closest={closest}
              itemKey={(field) => field.id}
              ItemComponent={FormulaFieldItem}
              context={undefined}
              onSelect={insertField}
              listClassName="formula-field-chips"
              emptyContent={<span className="dialog-hint">No field matches.</span>}
            />
          )}
          {fields.length < SEARCH_FROM && (
            <div className="formula-field-chips">
              {shown.map((field) => (
              <button key={field.id} type="button" className="formula-field-chip" title={formulaFieldRef(field.id)} onClick={() => insertField(field)}>
                {field.label}
              </button>
              ))}
              {shown.length === 0 && <span className="dialog-hint">No field matches.</span>}
            </div>
          )}
        </div>
      )}
      <span className="dialog-hint">Functions as in Google Sheets: {FORMULA_FUNCTIONS.join(', ')}. Text in quotes; <code>&amp;</code> joins text; <code>=</code> and <code>&lt;&gt;</code> compare.</span>
      <span className="dialog-hint">The nodes under a row, as lists (like a range in Sheets): <code>children.hours</code> (its children&apos;s), <code>descendants.hours</code> (everything under it), e.g. <code>SUM(descendants.hours)</code>, <code>COUNTA(children.full_name)</code>.</span>
    </div>
  );
}

/** Fields the formula reads that the table does not have (a typo, or a deleted column). */
function unknownFieldIds(text: string, fields: FormulaFieldChoice[]): string[] {
  if (!text.trim()) return [];
  const known = new Set(fields.map((field) => field.id));
  try {
    const formula = compileColumnFormula(text);
    return [...new Set([...formula.fieldIds, ...Object.values(formula.namedFieldIds).flat()])].filter((id) => !known.has(id));
  } catch {
    return []; // a syntax error, reported on its own
  }
}
