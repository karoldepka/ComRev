'use client';

import { ShieldAlert, ShieldCheck } from 'lucide-react';

type Props = {
  rule: string;
  /** Loaded cells of the column breaking a rule. */
  failures: number;
  /** Opens the rule editor (absent: the rule is shown only). */
  onClick?: () => void;
};

/** A column's validation rule on its header: a quiet check when every loaded cell passes, a count when not. */
export default function ColumnRuleBadge({ rule, failures, onClick }: Props) {
  const title = failures
    ? `Rule "${rule}": ${failures} loaded cell${failures === 1 ? '' : 's'} break${failures === 1 ? 's' : ''} it`
    : `Rule "${rule}": every loaded cell passes`;
  return (
    <button
      type="button"
      className={failures ? 'col-rule-badge col-rule-badge-failing' : 'col-rule-badge'}
      title={title}
      aria-label={title}
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}
      disabled={!onClick}
    >
      {failures ? <ShieldAlert size={12} aria-hidden /> : <ShieldCheck size={12} aria-hidden />}
      {failures > 0 && <span>{failures}</span>}
    </button>
  );
}
