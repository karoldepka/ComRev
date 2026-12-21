'use client';

import DialogCloseButton from '../ui/DialogCloseButton';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import type { DataRow } from '../../types/table';
import type { ClassBadge } from './classBadges';
import ClassBadgeIcon from './ClassBadgeIcon';
import { rowTitle } from './search';
import logger from '../../utils/logger';
import { coloredStyle } from '../../services/themeColors';

export type NodeProperties = {
  row: DataRow;
  tableId: string;
  badges: ClassBadge[];
  /** Its classes with every class they inherit from (its effective classes). */
  effectiveBadges: ClassBadge[];
  parents: DataRow[];
  childCount: number;
  descendantCount: number;
  /** e.g. "1h 05m" (null = nothing tracked). */
  tracked: string | null;
  timerRunning: boolean;
  /** Shareable link to the node (its Full Name cell). */
  url: string;
};

type Props = NodeProperties & {
  onClose: () => void;
  onOpenNode: (rowId: string) => void;
  /** Open a class's own table; class chips are plain labels without it. */
  onOpenClass?: (badge: ClassBadge) => void;
  /** Change the node's own classes (opens the class picker at `anchor`); read-only without it. */
  onEditClasses?: (anchor: { top: number; left: number }) => void;
  /** A popover of the dialog (the class picker) is open: Escape is its, not the dialog's. */
  childPopoverOpen?: boolean;
};

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function formatWhen(value: unknown): string {
  const iso = text(value);
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function ClassChips({ badges, onOpenClass }: { badges: ClassBadge[]; onOpenClass?: (badge: ClassBadge) => void }) {
  return (
    <span className="properties-classes">
      {badges.map((badge) => (onOpenClass ? (
        <button
          key={badge.id}
          type="button"
          className="row-class-chip row-class-chip-link"
          style={coloredStyle(badge.color)}
          title={`Open the table of ${badge.name} nodes`}
          onClick={() => onOpenClass(badge)}
        >
          <ClassBadgeIcon badge={badge} />{badge.name}
        </button>
      ) : (
        <span key={badge.id} className="row-class-chip" style={coloredStyle(badge.color)}>
          <ClassBadgeIcon badge={badge} />{badge.name}
        </span>
      )))}
    </span>
  );
}

function CopyButton({ value, what }: { value: string; what: string }) {
  const copy = () => {
    navigator.clipboard.writeText(value)
      .then(() => toast.success(`${what} copied`))
      .catch((err: unknown) => {
        logger.warn({ err }, `could not copy ${what}`);
        toast.error(`Could not copy ${what.toLowerCase()}`);
      });
  };
  return <button type="button" className="properties-copy" onClick={copy}>Copy</button>;
}

/** A node's properties (like Windows' "Properties"): what it is, where it sits, who/when, time tracked. */
export default function NodePropertiesDialog(props: Props) {
  const {
    row, tableId, badges, effectiveBadges, parents, childCount, descendantCount, tracked, timerRunning, url,
    onClose, onOpenNode, onOpenClass, onEditClasses, childPopoverOpen = false,
  } = props;
  const [showAdvanced, setShowAdvanced] = useState(false);
  const id = String(row['id'] ?? '');
  const title = rowTitle(row);

  useEffect(() => {
    if (childPopoverOpen) return undefined;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, childPopoverOpen]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog properties-dialog" role="dialog" aria-modal="true" aria-label={`Properties of ${title}`} onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">{title}</h2>
        <p className="dialog-context">Properties</p>

        <dl className="properties-list">
          <Field label="Full Name">{title}</Field>
          <Field label="Classes">
            {badges.length === 0 ? '—' : <ClassChips badges={badges} onOpenClass={onOpenClass} />}
            {onEditClasses && (
              <button
                type="button"
                className="properties-link properties-edit-classes"
                title="Choose this node's classes"
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  onEditClasses({ top: rect.bottom + 4, left: rect.left });
                }}
              >
                Edit…
              </button>
            )}
          </Field>
          <Field label="Effective Classes">
            <span title="Its classes and every class they inherit from">
              {effectiveBadges.length === 0 ? '—' : <ClassChips badges={effectiveBadges} onOpenClass={onOpenClass} />}
            </span>
          </Field>

          <dt className="properties-section">Hierarchy</dt><dd className="properties-section" />
          <Field label={parents.length > 1 ? 'Parents' : 'Parent'}>
            {parents.length === 0 ? 'Top level' : parents.map((parent, index) => (
              <span key={String(parent['id'] ?? index)}>
                {index > 0 && ', '}
                <button type="button" className="properties-link" onClick={() => onOpenNode(String(parent['id'] ?? ''))}>
                  {rowTitle(parent)}
                </button>
              </span>
            ))}
          </Field>
          <Field label="Children">{childCount}{descendantCount > childCount ? ` (${descendantCount} descendants)` : ''}</Field>

          <dt className="properties-section">History</dt><dd className="properties-section" />
          <Field label="Created">{formatWhen(row['when_created'])}{text(row['who_created']) ? ` by ${text(row['who_created'])}` : ''}</Field>
          <Field label="Last modified">{formatWhen(row['when_last_modified'])}{text(row['who_last_modified']) ? ` by ${text(row['who_last_modified'])}` : ''}</Field>
          <Field label="Last touched">{formatWhen(row['when_last_touched'])} (opened or edited)</Field>

          <dt className="properties-section">Time tracking</dt><dd className="properties-section" />
          <Field label="Tracked">{tracked ?? '—'}{timerRunning ? ' (timer running)' : ''}</Field>
        </dl>

        <button type="button" className="dialog-advanced-toggle" onClick={() => setShowAdvanced((shown) => !shown)}>
          {showAdvanced ? '▾' : '▸'} Advanced
        </button>
        {showAdvanced && (
          <dl className="properties-list">
            <Field label="Id"><code>{id}</code> <CopyButton value={id} what="Id" /></Field>
            <Field label="Table"><code>{tableId}</code></Field>
            <Field label="Link"><span className="properties-url">{url}</span> <CopyButton value={url} what="Link" /></Field>
          </dl>
        )}

        <div className="dialog-actions">
          <button type="button" className="dialog-btn-primary" autoFocus onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
