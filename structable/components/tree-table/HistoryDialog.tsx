'use client';

import DialogCloseButton from '../ui/DialogCloseButton';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHistory } from '../../hooks/useHistory';
import {
  describeEdit, descriptionParts, editorLabel, nodesOf, type HistoryEntry, type HistoryNode, type HistoryScope,
} from '../../services/history';
import ItemLink from '../ItemLink';
import type { ClassBadge } from './classBadges';
import { LoadingLabel } from '../Spinner';

type Props = {
  /** Where it was opened: a table, a node or a cell. */
  scope: HistoryScope;
  /** What the scope is, in words ("this table", "“Plan”", "Status of “Plan”"). */
  subject: string;
  columnTitle: (columnId: string) => string;
  /** Class icons of a node with these classes. */
  badgesFor: (classIds: string[]) => ClassBadge[];
  /** A node as this device knows it: names those made here that the server does not have yet. */
  localNode: (id: string) => HistoryNode | undefined;
  /** The choice between values in conflict, given the history read so far (who made which). */
  conflictChooser?: (entries: HistoryEntry[]) => React.ReactNode;
  onClose: () => void;
};

/** An edit in words, each node it names a link to that node (with its class icons). */
function EditDescription({ entry, nodes, tableId, columnTitle, badgesFor, onNavigate }: {
  entry: HistoryEntry;
  nodes: Record<string, HistoryNode>;
  tableId: string;
  columnTitle: (columnId: string) => string;
  badgesFor: (classIds: string[]) => ClassBadge[];
  onNavigate: () => void;
}) {
  const parts = descriptionParts(describeEdit(entry, nodes, columnTitle));
  return (
    <span className="history-what">
      {parts.map((part, index) => {
        if ('text' in part) return <span key={index}>{part.text}</span>;
        const node = nodes[part.nodeId];
        return (
          <ItemLink
            key={index}
            tableId={entry.table_id && entry.table_id !== 'tables' ? entry.table_id : tableId}
            rowId={part.nodeId}
            title={node?.full_name || 'a node'}
            badges={badgesFor(node?.classes ?? [])}
            onNavigate={onNavigate}
          />
        );
      })}
    </span>
  );
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function dayOf(entry: HistoryEntry): string {
  return dayFormat.format(new Date(entry.when));
}

/** Entries grouped by day, newest first. */
function byDay(entries: HistoryEntry[]): [string, HistoryEntry[]][] {
  const days = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    const day = dayOf(entry);
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  return [...days];
}

/** Who made an edit (click: only theirs), and whether it is only on this device yet. */
function Editor({ entry, onPick }: { entry: HistoryEntry; onPick: (person: { id: string; label: string }) => void }) {
  const label = editorLabel(entry);
  const { who } = entry;
  return (
    <span className="history-who">
      {entry.waiting && <span className="history-waiting" title="Saved on this device, not on the server yet">not synced yet</span>}
      {who ? (
        <button type="button" title="Show only this person's changes" onClick={() => onPick({ id: who, label })}>{label}</button>
      ) : label}
    </span>
  );
}

/**
 * Who changed what and when: every edit of a cell, a node, a table, or (Everywhere) of all tables the reader can
 * see, newest first; those made here and not sent yet too (marked). Clicking a person shows only their edits.
 */
export default function HistoryDialog({ scope, subject, columnTitle, badgesFor, localNode, conflictChooser, onClose }: Props) {
  const [everywhere, setEverywhere] = useState(false);
  const [person, setPerson] = useState<{ id: string; label: string } | null>(null);
  const isTable = !scope.rowId;

  const effective = useMemo<HistoryScope>(
    () => ({ ...(everywhere ? {} : scope), who: person?.id }),
    [everywhere, scope, person],
  );

  const { entries, loaded, error, loadingOlder, loadOlder } = useHistory(effective);
  const nodes = nodesOf(entries ?? [], loaded?.nodes ?? {}, localNode);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  const where = everywhere ? 'all tables you can see' : subject;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog history-dialog" role="dialog" aria-modal="true" aria-label="History" onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">History</h2>
        <p className="dialog-context">
          Every change to {where}{person ? ` by ${person.label}` : ''}, newest first.
        </p>
        <div className="history-filters">
          {isTable && (
            <div className="history-switch" role="group" aria-label="Which edits">
              <button type="button" aria-pressed={!everywhere} onClick={() => setEverywhere(false)}>This table</button>
              <button type="button" aria-pressed={everywhere} onClick={() => setEverywhere(true)}>Everywhere</button>
            </div>
          )}
          {person && (
            <button type="button" className="history-person-filter" onClick={() => setPerson(null)} title="Show everyone's changes">
              Only {person.label} ✕
            </button>
          )}
        </div>
        {conflictChooser?.(entries ?? [])}
        {error && (
          <p className="dialog-error">
            {entries ? 'Only what this device has is shown; the rest could not be loaded' : 'Could not load the history'}: {error}
          </p>
        )}
        {!error && loaded?.copyFrom && (
          <p className="history-copy">
            The server could not be reached: shown as of {new Date(loaded.copyFrom).toLocaleString()}, with your changes since.
          </p>
        )}
        {!loaded && !error && <p className="history-copy"><LoadingLabel /></p>}
        {loaded && entries?.length === 0 && <p className="dialog-body">No changes recorded yet.</p>}
        {entries && entries.length > 0 && (
          <div className="history-list">
            {byDay(entries).map(([day, dayEntries]) => (
              <section key={day}>
                <h3 className="history-day">{day}</h3>
                <ul>
                  {dayEntries.map((entry) => (
                    <li key={entry.id} className="history-item">
                      <time className="history-time" dateTime={entry.when} title={new Date(entry.when).toLocaleString()}>
                        {timeFormat.format(new Date(entry.when))}
                      </time>
                      <EditDescription
                        entry={entry}
                        nodes={nodes}
                        tableId={scope.tableId ?? ''}
                        columnTitle={columnTitle}
                        badgesFor={badgesFor}
                        onNavigate={onClose}
                      />
                      <Editor entry={entry} onPick={setPerson} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {loaded?.nextBefore && (
              <button type="button" className="dialog-btn-secondary history-older" disabled={loadingOlder} onClick={loadOlder}>
                {loadingOlder ? <LoadingLabel /> : 'Show older changes'}
              </button>
            )}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
