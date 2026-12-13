'use client';

import DialogCloseButton from './ui/DialogCloseButton';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { breakingSamples, compileRule, isEmptyValue, type RuleSample, type RuleScope } from '../services/validation';

/** A scope the rule can be saved in, with what it then checks: 'every cell of this row (not its name)'. */
export type RuleReach = { scope: RuleScope; label: string; appliesTo: string; initialRule: string };

type Props = {
  /** What the rule is for, in words: 'column "Stars"', 'row "Plan"'. */
  targetLabel: string;
  /** Where the rule can go (one for a column; a row's own or its subtree for a node); the first with a rule is chosen. */
  reaches: RuleReach[];
  /** The loaded values a rule in that scope would judge, for the live preview. */
  samplesFor: (scope: RuleScope) => RuleSample[];
  /** Saves the rule (null: none) in `scope`; the other scopes offered lose theirs. */
  onSave: (scope: RuleScope, rule: string | null) => void;
  onClose: () => void;
};

const EXAMPLES: [string, string][] = [
  ['>0', 'more than 0 (also >= < <= = !=)'],
  ['1..10', 'from 1 to 10'],
  ['>0, <100', 'both (also "and"); "or" for either'],
  ['required', 'not empty (empty cells pass any other rule)'],
  ['unique', 'no other cell holds the same value'],
  ['in todo|doing|done', 'one of these (offered as a list when editing)'],
  ['<=today', 'a date until today (also past, future, today+7)'],
  ['integer', 'also number, date, email, url, empty'],
  ['len<=80', 'at most 80 characters'],
  ['contains rust', 'also starts with, ends with'],
  ['/^[A-Z]/', 'a regular expression'],
  ['not contains tbd', 'the opposite of a rule'],
  ['value > _.forks', 'a formula of value and the row\'s fields (_.field)'],
  ['>0; Must be positive', 'after ";": the message to show'],
];

const MAX_LISTED = 5;

function previewWords(rule: string, samples: RuleSample[]): string {
  const failing = breakingSamples(rule, samples);
  if (failing.length === 0) {
    const filled = samples.filter((sample) => !isEmptyValue(sample.value)).length;
    return `All ${samples.length} loaded cells pass (${filled} filled).`;
  }
  const names = failing.slice(0, MAX_LISTED).map((sample) => sample.label).join(', ');
  return `${failing.length} of ${samples.length} loaded cells break it: ${names}${failing.length > MAX_LISTED ? ', …' : ''}`;
}

/** Edit the validation rule of a column or node; shows at once which loaded cells it would mark. */
export default function ValidationRuleDialog({ targetLabel, reaches, samplesFor, onSave, onClose }: Props) {
  const initial = reaches.find((reach) => reach.initialRule) ?? reaches[0];
  const [scope, setScope] = useState<RuleScope>(initial.scope);
  const [rule, setRule] = useState(initial.initialRule);
  const reach = reaches.find((candidate) => candidate.scope === scope) ?? initial;

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const samples = useMemo(() => samplesFor(scope), [samplesFor, scope]);
  const compiled = rule.trim() ? compileRule(rule) : null;
  const changed = rule !== initial.initialRule || scope !== initial.scope;
  const canSave = changed && (!compiled || compiled.ok);
  const hadRule = reaches.some((candidate) => candidate.initialRule);

  if (typeof document === 'undefined') return null;

  const save = (next: string | null) => {
    onSave(scope, next?.trim() ? next.trim() : null);
    onClose();
  };

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Validation rule of ${targetLabel}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Validation rule of {targetLabel}</h2>
        <p className="dialog-context">
          Checks {reach.appliesTo}. A cell that breaks it is marked, never changed or refused.
        </p>

        {reaches.length > 1 && (
          <div className="rule-reach" role="radiogroup" aria-label="Where the rule holds">
            {reaches.map((candidate) => (
              <label key={candidate.scope} className="rule-reach-option">
                <input
                  type="radio"
                  name="rule-reach"
                  checked={candidate.scope === scope}
                  onChange={() => setScope(candidate.scope)}
                />
                {candidate.label}
              </label>
            ))}
          </div>
        )}

        <label className="dialog-field">
          <span className="dialog-label">Rule</span>
          <input
            autoFocus
            value={rule}
            onChange={(e) => setRule(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && canSave) save(rule); }}
            placeholder="e.g. >0"
            spellCheck={false}
            aria-invalid={compiled?.ok === false}
          />
          {compiled?.ok === false && <span className="dialog-error">Not understood: {compiled.error}</span>}
          {compiled?.ok && <span className="dialog-hint" aria-live="polite">{previewWords(rule, samples)}</span>}
        </label>

        <dl className="rule-examples">
          {EXAMPLES.map(([example, meaning]) => (
            <div key={example} className="rule-example">
              <dt>
                <button type="button" className="rule-example-button" onClick={() => setRule(example)} title="Use this rule">
                  <code>{example}</code>
                </button>
              </dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>

        <div className="dialog-actions">
          {hadRule && (
            <button type="button" className="dialog-btn-secondary" onClick={() => save(null)}>
              Remove rule
            </button>
          )}
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="dialog-btn-primary" disabled={!canSave} onClick={() => save(rule)}>
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
