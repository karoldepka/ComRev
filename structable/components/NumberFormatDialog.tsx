'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import DialogCloseButton from './ui/DialogCloseButton';
import {
  COMMON_CURRENCIES, DEFAULT_CURRENCY, MAX_DECIMALS, NUMBER_STYLES, formatNumber, isCurrencyCode, numberFormatText, numericValue,
  type NumberFormat, type NumberStyle,
} from '../services/viewFormats';

type Props = {
  /** The column, in words: 'column "Price"'. */
  targetLabel: string;
  initialFormat: NumberFormat | undefined;
  /** The column's loaded values, for the preview (those that are numbers). */
  values: unknown[];
  /** Saves the format (null: numbers shown as they are). */
  onSave: (format: NumberFormat | null) => void;
  onClose: () => void;
};

const STYLE_LABELS: Record<NumberStyle, string> = {
  number: 'Number (1,234.57)',
  percent: 'Percent (0.25 → 25%)',
  currency: 'Currency ($1,234.57)',
  scientific: 'Scientific (1.23E3)',
};
const PREVIEW_COUNT = 4;
const EXAMPLE_NUMBERS = [1234.5678, 0.25, -42];

/** The first few different numbers of the column (or examples when it has none loaded). */
function previewNumbers(values: unknown[]): number[] {
  const numbers = [...new Set(values.map(numericValue).filter((value): value is number => value !== undefined))];
  return numbers.length > 0 ? numbers.slice(0, PREVIEW_COUNT) : EXAMPLE_NUMBERS;
}

/** The column's number format: style, decimals, thousands separators, currency; previewed on its own numbers. */
export default function NumberFormatDialog({ targetLabel, initialFormat, values, onSave, onClose }: Props) {
  const ids = useId();
  const [style, setStyle] = useState<NumberStyle>(initialFormat?.style ?? 'number');
  const [decimals, setDecimals] = useState(initialFormat?.decimals === undefined ? '' : String(initialFormat.decimals));
  const [grouping, setGrouping] = useState(initialFormat?.grouping !== false);
  const [currency, setCurrency] = useState(initialFormat?.currency ?? DEFAULT_CURRENCY);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  const decimalsNumber = decimals.trim() === '' ? undefined : Number(decimals);
  const decimalsError = decimalsNumber !== undefined && !(Number.isInteger(decimalsNumber) && decimalsNumber >= 0 && decimalsNumber <= MAX_DECIMALS)
    ? `A whole number from 0 to ${MAX_DECIMALS} (or empty: as many as the number has)` : null;
  const currencyError = style === 'currency' && !isCurrencyCode(currency.trim()) ? 'A currency code such as USD, EUR or PLN' : null;
  const format: NumberFormat | null = decimalsError || currencyError ? null : {
    style, decimals: decimalsNumber, grouping, ...(style === 'currency' ? { currency: currency.trim().toUpperCase() } : {}),
  };
  const preview = useMemo(() => previewNumbers(values), [values]);
  const canSave = format !== null && numberFormatText(format) !== numberFormatText(initialFormat ?? null);

  if (typeof document === 'undefined') return null;

  const save = (next: NumberFormat | null) => { onSave(next); onClose(); };
  const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && canSave) save(format); };

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={`Number format of ${targetLabel}`} onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Number format of {targetLabel}</h2>
        <p className="dialog-context">Only how numbers look in this view changes: editing, sorting and formulas use the numbers themselves.</p>

        <div className="dialog-field" role="radiogroup" aria-label="Style">
          {NUMBER_STYLES.map((option) => (
            <label key={option} className="dialog-check-row">
              <input type="radio" name={`${ids}-style`} checked={style === option} onChange={() => setStyle(option)} autoFocus={style === option} />
              {STYLE_LABELS[option]}
            </label>
          ))}
        </div>

        <div className="number-format-options">
          <label className="dialog-field">
            Decimals
            <input
              type="number" min={0} max={MAX_DECIMALS} value={decimals} placeholder="auto"
              onChange={(e) => setDecimals(e.target.value)} onKeyDown={onEnter} aria-invalid={decimalsError !== null}
            />
          </label>
          {style === 'currency' && (
            <label className="dialog-field">
              Currency
              <input
                value={currency} list={`${ids}-currencies`} spellCheck={false} maxLength={3}
                onChange={(e) => setCurrency(e.target.value)} onKeyDown={onEnter} aria-invalid={currencyError !== null}
              />
              <datalist id={`${ids}-currencies`}>
                {COMMON_CURRENCIES.map((code) => <option key={code} value={code} />)}
              </datalist>
            </label>
          )}
          {style !== 'scientific' && (
            <label className="dialog-check-row">
              <input type="checkbox" checked={grouping} onChange={(e) => setGrouping(e.target.checked)} />
              Thousands separators
            </label>
          )}
        </div>
        {(decimalsError ?? currencyError) && <p className="dialog-error" role="alert">{decimalsError ?? currencyError}</p>}

        <dl className="number-format-preview" aria-label="Preview" aria-live="polite">
          {preview.map((number) => (
            <div key={number}>
              <dt>{String(number)}</dt>
              <dd>{format ? formatNumber(number, format) : '—'}</dd>
            </div>
          ))}
        </dl>

        <div className="dialog-actions">
          {initialFormat && (
            <button type="button" className="dialog-btn-secondary" onClick={() => save(null)}>Remove format</button>
          )}
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="dialog-btn-primary" disabled={!canSave} onClick={() => save(format)}>Save</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
