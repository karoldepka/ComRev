'use client';

import DialogCloseButton from '../ui/DialogCloseButton';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  describeEdit, descriptionParts, editorLabel, fetchHistory, type HistoryEntry, type HistoryNode, type HistoryScope,
} from '../../services/history';
import logger from '../../utils/logger';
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
  /** The choice between values in conflict, given the history read so far (who made which). */
  conflictChooser?: (entries: HistoryEntry[]) => React.ReactNode;
  onClose: () => void;
};

type Loaded = { entries: HistoryEntry[]; nodes: Record<string, HistoryNode>; nextBefore: string | null };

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

/**
 * Who changed what and when: every stored edit of a cell, a node, a table, or (Everywhere) of all tables the
 * reader can see, newest first. Clicking a person shows only their edits.
 */
export default function HistoryDialog({ scope, subject, columnTitle, badgesFor, conflictChooser, onClose }: Props) {
  const [everywhere, setEverywhere] = useState(false);
  const [person, setPerson] = useState<{ id: string; label: string } | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const isTable = !scope.rowId;

  const effective = useMemo<HistoryScope>(
    () => ({ ...(everywhere ? {} : scope), who: person?.id }),
    [everywhere, scope, person],
  );

  useEffect(() => {
    let current = true;
    setLoaded(null);
    setError(null);
    const started = performance.now();
    fetchHistory(effective)
      .then((page) => {
        if (!current) return;
        logger.info({ entries: page.entries.length, ms: Math.round(performance.now() - started) }, 'history loaded');
        setLoaded({ entries: page.entries, nodes: page.nodes, nextBefore: page.next_before });
      })
      .catch((err: unknown) => {
        if (!current) return;
        logger.warn({ err, scope: effective }, 'history: could not load');
        setError(String(err instanceof Error ? err.message : err));
      });
    return () => { current = false; };
  }, [effective]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const loadOlder = () => {
    if (!loaded?.nextBefore) return;
    setLoadingOlder(true);
    fetchHistory(effective, loaded.nextBefore)
      .then((page) => setLoaded((previous) => previous && {
        entries: [...previous.entries, ...page.entries],
        nodes: { ...previous.nodes, ...page.nodes },
        nextBefore: page.next_before,
      }))
      .catch((err: unknown) => {
        logger.warn({ err, scope: effective }, 'history: could not load older edits');
        setError(String(err instanceof Error ? err.message : err));
      })
      .finally(() => setLoadingOlder(false));
  };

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
        {conflictChooser?.(loaded?.entries ?? [])}
        {error && <p className="dialog-error">Could not load the history: {error}</p>}
        {!loaded && !error && <p className="dialog-context"><LoadingLabel /></p>}
        {loaded && loaded.entries.length === 0 && <p className="dialog-body">No changes recorded yet.</p>}
        {loaded && loaded.entries.length > 0 && (
          <div className="history-list">
            {byDay(loaded.entries).map(([day, entries]) => (
              <section key={day}>
                <h3 className="history-day">{day}</h3>
                <ul>
                  {entries.map((entry) => (
                    <li key={entry.id} className="history-item">
                      <time className="history-time" dateTime={entry.when} title={new Date(entry.when).toLocaleString()}>
                        {timeFormat.format(new Date(entry.when))}
                      </time>
                      <EditDescription
                        entry={entry}
                        nodes={loaded.nodes}
                        tableId={scope.tableId ?? ''}
                        columnTitle={columnTitle}
                        badgesFor={badgesFor}
                        onNavigate={onClose}
                      />
                      {entry.who ? (
                        <button
                          type="button"
                          className="history-who"
                          title="Show only this person's changes"
                          onClick={() => setPerson({ id: entry.who as string, label: editorLabel(entry) })}
                        >
                          {editorLabel(entry)}
                        </button>
                      ) : (
                        <span className="history-who">{editorLabel(entry)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {loaded.nextBefore && (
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
