'use client';

import { useMemo, useState } from 'react';
import { useTables } from '../hooks/useTables';
import { askToSignIn, useSession } from '../services/auth';
import { takeOver, withoutOwner } from '../services/ownership';
import { named, searchList } from '../utils/listSearch';
import { problemOf } from '../utils/problems';
import ClosestNote from './ClosestNote';

/** From here on a list has a search box. */
const LONG_LIST = 8;

/**
 * What the setup link opens: whoever is signed in becomes the owner of the tables (and boards, classes, nodes) that
 * were made before there were accounts. They are private then, but for those left open here.
 */
export default function TakeOverPage() {
  const session = useSession();
  const [tables, , isKnown] = useTables();
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState<{ is: 'asking' } | { is: 'working' } | { is: 'done'; owned: number } | { is: 'refused'; reason: string }>({ is: 'asking' });
  const unowned = useMemo(() => withoutOwner(tables), [tables]);

  const toggle = (id: string) => setOpenIds((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const take = async () => {
    setState({ is: 'working' });
    try {
      setState({ is: 'done', owned: await takeOver([...openIds]) });
    } catch (error) {
      setState({ is: 'refused', reason: problemOf(error).reason });
    }
  };

  return (
    <main className="sign-in-screen">
      <div className="sign-in-card take-over-card">
        <h1 className="sign-in-title">Make this Structable yours</h1>
        {!session && (
          <>
            <p className="sign-in-text">What you take over belongs to your account. Sign in to go on.</p>
            <button type="button" className="dialog-btn-primary" onClick={askToSignIn}>Sign in</button>
          </>
        )}
        {session && state.is === 'done' && (
          <>
            <p className="sign-in-text" role="status">Done: {state.owned} tables, boards, classes and other nodes are yours now.</p>
            {/* A full load: everything is read again, as their owner. */}
            <button type="button" className="dialog-btn-primary" onClick={() => window.location.assign('/')}>Open my tables</button>
          </>
        )}
        {session && state.is !== 'done' && (
          <>
            <p className="sign-in-text">
              {isKnown ? `${unowned.length} tables` : 'The tables'} made before there were accounts are open to everyone. They
              become yours, <strong>{session.user.email ?? 'the account you are signed in with'}</strong>, and nobody else can open
              them, with their boards, classes and nodes. You can share any of them later.
            </p>
            <OpenTables tables={unowned} openIds={openIds} onToggle={toggle} />
            {state.is === 'refused' && <p className="sign-in-text dialog-error" role="alert">Not done: {state.reason}</p>}
            <button type="button" className="dialog-btn-primary" disabled={state.is === 'working' || !isKnown} onClick={() => void take()}>
              {state.is === 'working' ? 'Working…' : 'Make them mine'}
            </button>
          </>
        )}
      </div>
    </main>
  );
}

type OpenTablesProps = { tables: readonly { id: string; title: string }[]; openIds: ReadonlySet<string>; onToggle: (id: string) => void };

/** Which tables stay as open as they are. */
function OpenTables({ tables, openIds, onToggle }: OpenTablesProps) {
  const [search, setSearch] = useState('');
  const { items: shown, closest } = searchList(tables, search, (table) => named(table.title || table.id));
  if (tables.length === 0) return null;
  return (
    <fieldset className="take-over-tables">
      <legend className="dialog-label">Leave open, to anyone with the link, who can also edit</legend>
      <p className="dialog-hint">For example a table that a program adds rows to without signing in.</p>
      {tables.length >= LONG_LIST && (
        <input
          type="search"
          value={search}
          placeholder="Search tables"
          aria-label="Search tables"
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setSearch('');
            if (event.key === 'Enter' && search.trim() && shown.length > 0) onToggle(shown[0].id);
          }}
        />
      )}
      <ClosestNote query={search} closest={closest} />
      <ul className="take-over-list">
        {shown.map((table) => (
          <li key={table.id}>
            <label><input type="checkbox" checked={openIds.has(table.id)} onChange={() => onToggle(table.id)} /> {table.title || 'Untitled table'}</label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
