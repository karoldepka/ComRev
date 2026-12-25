'use client';

import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import DialogCloseButton from './ui/DialogCloseButton';
import { CELL_COLORS, colorRuleHolds, columnColorsText, scaleRange, scaleShade, type CellColor, type ColorRule, type ColorScale, type ColumnColors } from '../services/viewColors';
import { compileRule, type RuleSample } from '../services/validation';

type Props = {
  /** The column, in words: 'column "Status"'. */
  targetLabel: string;
  initialColors: ColumnColors;
  /** The column's loaded values, for the live preview. */
  samples: RuleSample[];
  /** Saves the colors (no rules and no scale: none). */
  onSave: (colors: ColumnColors) => void;
  onClose: () => void;
};

const COLOR_LABELS: Record<CellColor, string> = {
  red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple', gray: 'Gray',
};
const EXAMPLES: [string, string][] = [
  ['>100', 'more than 100 (also >= < <= = !=, 1..10)'],
  ['in done|ok', 'one of these'],
  ['<today', 'a date before today (also past, future, today+7)'],
  ['contains urgent', 'also starts with, ends with, /regex/'],
  ['empty', 'an empty cell (other rules never color one)'],
  ['value > _.budget', 'a formula of the value and the row’s fields'],
];
const DEFAULT_SCALE: ColorScale = { low: 'red', high: 'green' };

/** One of the cell colors, as a row of swatches. */
function ColorSwatches({ label, value, onChange }: { label: string; value: CellColor; onChange: (color: CellColor) => void }) {
  return (
    <div className="color-swatches" role="radiogroup" aria-label={label}>
      {CELL_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={value === color}
          aria-label={COLOR_LABELS[color]}
          title={COLOR_LABELS[color]}
          className={`color-swatch cell-swatch-${color}`}
          onClick={() => onChange(color)}
        />
      ))}
    </div>
  );
}

/** A new rule's color: the next one not used yet. */
const nextColor = (rules: ColorRule[]): CellColor => CELL_COLORS.find((color) => !rules.some((rule) => rule.color === color)) ?? 'gray';

/** How many loaded cells each rule colors (a cell goes to the first rule that holds, as it is shown). */
function coloredCounts(rules: ColorRule[], samples: RuleSample[]): number[] {
  const counts = rules.map(() => 0);
  for (const { value, context } of samples) {
    const index = rules.findIndex((rule) => rule.when.trim() && colorRuleHolds(rule.when, value, context.row));
    if (index >= 0) counts[index] += 1;
  }
  return counts;
}

/** Colors a column's cells by their values (Sheets' conditional formatting); the first rule that holds wins. */
export default function ColorRulesDialog({ targetLabel, initialColors, samples, onSave, onClose }: Props) {
  const initialRules = initialColors.rules;
  const [rules, setRules] = useState<ColorRule[]>(() => (initialRules.length > 0 || initialColors.scale ? initialRules : [{ when: '', color: 'green' }]));
  const [scale, setScale] = useState<ColorScale | undefined>(initialColors.scale);
  const range = useMemo(() => scaleRange(samples.map((sample) => sample.value)), [samples]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const counts = useMemo(() => coloredCounts(rules, samples), [rules, samples]);
  const errors = rules.map((rule) => {
    if (!rule.when.trim()) return null;
    const compiled = compileRule(rule.when);
    return compiled.ok ? null : compiled.error;
  });
  const canSave = errors.every((error) => error === null) && columnColorsText({ rules, scale }) !== columnColorsText(initialColors);

  if (typeof document === 'undefined') return null;

  const update = (index: number, change: Partial<ColorRule>) => setRules((prev) => prev.map((rule, at) => (at === index ? { ...rule, ...change } : rule)));
  const remove = (index: number) => setRules((prev) => prev.filter((_, at) => at !== index));
  const move = (index: number, by: -1 | 1) => setRules((prev) => {
    const next = [...prev];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    return next;
  });
  const add = (when = '') => setRules((prev) => [...prev.filter((rule) => rule.when.trim()), { when, color: nextColor(prev) }]);
  const save = (next: ColumnColors) => {
    onSave({ ...next, rules: next.rules.filter((rule) => rule.when.trim()).map((rule) => ({ ...rule, when: rule.when.trim() })) });
    onClose();
  };

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={`Colors of ${targetLabel}`} onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Colors of {targetLabel}</h2>
        <p className="dialog-context">A cell gets the color of the first rule its value meets. Rules are written as validation rules.</p>

        <ol className="color-rules">
          {rules.map((rule, index) => (
            <li key={index} className="color-rule">
              <div className="color-rule-line">
                <input
                  autoFocus={index === rules.length - 1}
                  value={rule.when}
                  onChange={(e) => update(index, { when: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter' && canSave) save({ rules, scale }); }}
                  placeholder="e.g. >100"
                  spellCheck={false}
                  aria-label={`Rule ${index + 1}`}
                  aria-invalid={errors[index] !== null}
                />
                <ColorSwatches label={`Color of rule ${index + 1}`} value={rule.color} onChange={(color) => update(index, { color })} />
                <button type="button" className="color-rule-button" aria-label="Move up" title="Move up (checked earlier)" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
                <button type="button" className="color-rule-button" aria-label="Move down" title="Move down (checked later)" disabled={index === rules.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
                <button type="button" className="color-rule-button" aria-label="Remove this rule" title="Remove this rule" onClick={() => remove(index)}><X size={14} /></button>
              </div>
              {errors[index] !== null && <span className="dialog-error">Not understood: {errors[index]}</span>}
              {errors[index] === null && rule.when.trim() && (
                <span className="dialog-hint" aria-live="polite">{counts[index]} of {samples.length} loaded cells</span>
              )}
            </li>
          ))}
        </ol>
        <button type="button" className="dialog-btn-secondary color-rule-add" onClick={() => add()}>
          <Plus size={14} /> Add a rule
        </button>

        <div className="color-scale">
          <label className="dialog-check-row">
            <input type="checkbox" checked={scale !== undefined} onChange={(e) => setScale(e.target.checked ? DEFAULT_SCALE : undefined)} />
            Shade the numbers no rule colors, from the lowest to the highest (a color scale)
          </label>
          {scale && (
            <>
              <div className="color-rule-line">
                <span className="color-scale-label">Lowest</span>
                <ColorSwatches label="Color of the lowest number" value={scale.low} onChange={(low) => setScale({ ...scale, low })} />
              </div>
              <div className="color-rule-line">
                <span className="color-scale-label">Highest</span>
                <ColorSwatches label="Color of the highest number" value={scale.high} onChange={(high) => setScale({ ...scale, high })} />
              </div>
              <div className="color-scale-preview" aria-label="Preview of the scale">
                {range
                  ? [range.min, (range.min + range.max) / 2, range.max].map((number) => (
                    <span key={number} style={{ background: scaleShade(scale, number, range) }}>{number.toLocaleString()}</span>
                  ))
                  : <span className="dialog-hint">The loaded cells have no two different numbers to shade yet.</span>}
              </div>
            </>
          )}
        </div>

        <dl className="rule-examples">
          {EXAMPLES.map(([example, meaning]) => (
            <div key={example} className="rule-example">
              <dt>
                <button type="button" className="rule-example-button" onClick={() => add(example)} title="Add this rule">
                  <code>{example}</code>
                </button>
              </dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>

        <div className="dialog-actions">
          {(initialRules.length > 0 || initialColors.scale) && (
            <button type="button" className="dialog-btn-secondary" onClick={() => save({ rules: [] })}>Remove colors</button>
          )}
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="dialog-btn-primary" disabled={!canSave} onClick={() => save({ rules, scale })}>Save</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
