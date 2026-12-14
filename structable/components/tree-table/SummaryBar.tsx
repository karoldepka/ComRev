'use client';

import { useState, type KeyboardEvent } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { nanoid } from 'nanoid';
import { Sigma, X } from 'lucide-react';

export type SummaryResult = { value: unknown } | { error: string };

type Props = {
  summaries: { id: string; formula: string }[];
  /** The summary of a formula over the view's rows (or why it cannot be computed). */
  resultOf: (formula: string) => SummaryResult;
  /** How many rows the summaries count (shown in their tooltips). */
  rowCount: number;
  /** Sets a summary's formula; null removes it. */
  onChange: (summaryId: string, formula: string | null) => void;
};

const NUMBER_FORMAT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function shownValue(result: SummaryResult): string {
  if ('error' in result) return '#ERR';
  const { value } = result;
  if (typeof value === 'number') return NUMBER_FORMAT.format(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return value === null || value === undefined ? '' : String(value);
}

/** One example per total (shown one per line in the editor). */
const EXAMPLES: [string, string][] = [
  ['COUNTIF(_.done)', 'rows where done is ticked'],
  ['COUNTIF(_.status, "done")', 'rows whose status is done'],
  ['COUNTIF(_.hours, ">2")', 'rows with more than 2 hours'],
  ['SUMIF(!_.done, _.hours)', 'hours of the rows not done'],
  ['SUMIF(_.status, "done", _.hours)', 'hours of the rows whose status is done'],
  ['AVERAGEIF(_.done, true, _.hours)', 'average hours of the done rows'],
  ['SUM(_.hours)', 'all hours'],
  ['ROUND(AVERAGE(_.price), 2)', 'average price, 2 decimals'],
  ['MIN(_.price) & " – " & MAX(_.price)', 'cheapest – dearest'],
  ['COUNTA(_.full_name)', 'rows with a name'],
  ['ROUND(COUNTIF(_.done) / COUNTA(_.id) * 100) & "%"', 'share done'],
];

/** Writes or changes one summary; shows its value (or its error) as it is typed. */
function SummaryEditor({ initial, resultOf, onSave, onRemove, onClose }: {
  initial: string;
  resultOf: Props['resultOf'];
  onSave: (formula: string) => void;
  onRemove?: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const result = text.trim() ? resultOf(text) : null;
  const canSave = result !== null && !('error' in result);
  const save = () => { if (canSave) onSave(text.trim()); };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
  };
  return (
    <div className="summary-editor">
      <label className="dialog-field">
        <span className="dialog-label">Summary of the rows</span>
        <input
          autoFocus
          className="dialog-input"
          value={text}
          placeholder="COUNTIF(_.done)"
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </label>
      {result && ('error' in result
        ? <p className="dialog-hint summary-editor-error" role="alert">{result.error}</p>
        : <p className="dialog-hint" role="status">= <strong>{shownValue(result)}</strong></p>)}
      <p className="dialog-hint">
        Totals over the rows as in Google Sheets, combined with any formula function; a row&apos;s field is
        <code> _.field</code> (or <code>row.field</code>). Click an example to use it:
      </p>
      <ul className="summary-examples">
        {EXAMPLES.map(([formula, meaning]) => (
          <li key={formula}>
            <button type="button" className="summary-example" onClick={() => setText(formula)}>
              <code>{formula}</code> <span>— {meaning}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="dialog-actions">
        {onRemove && <button type="button" className="dialog-btn-secondary" onClick={onRemove}>Remove</button>}
        <button type="button" className="dialog-btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="dialog-btn-primary" disabled={!canSave} onClick={save}>Save</button>
      </div>
    </div>
  );
}

/** One place: a summary chip (click to edit) or the add button, with its editor in a popover. */
function SummarySlot({ summary, resultOf, rowCount, onChange }: Omit<Props, 'summaries'> & { summary?: { id: string; formula: string } }) {
  const [open, setOpen] = useState(false);
  const result = summary ? resultOf(summary.formula) : null;
  const close = () => setOpen(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {summary && result ? (
          <button
            type="button"
            className={`summary-chip${'error' in result ? ' summary-chip-error' : ''}`}
            title={'error' in result ? `${summary.formula}: ${result.error}` : `${summary.formula} over ${rowCount} rows (click to change)`}
          >
            <span className="summary-chip-formula">{summary.formula}</span>
            <span className="summary-chip-value">{shownValue(result)}</span>
          </button>
        ) : (
          <button type="button" className="summary-add" title="Add a summary of the rows (e.g. COUNTIF, SUM)" aria-label="Add a summary">
            <Sigma size={16} />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="bottom" align="end" sideOffset={4} collisionPadding={16} className="view-settings-popover summary-popover" aria-label="Summary">
          <SummaryEditor
            initial={summary?.formula ?? ''}
            resultOf={resultOf}
            onSave={(formula) => { onChange(summary?.id ?? nanoid(), formula); close(); }}
            onRemove={summary ? () => { onChange(summary.id, null); close(); } : undefined}
            onClose={close}
          />
          <Popover.Close className="summary-popover-close" aria-label="Close"><X size={14} /></Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The view's summaries over its rows (Σ adds one): counts, totals, averages, as under a column in a spreadsheet. */
export default function SummaryBar({ summaries, ...rest }: Props) {
  return (
    <div className="summary-bar" role="group" aria-label="Summaries of the rows">
      {summaries.map((summary) => <SummarySlot key={summary.id} summary={summary} {...rest} />)}
      <SummarySlot {...rest} />
    </div>
  );
}
