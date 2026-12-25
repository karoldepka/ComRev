'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import AppLink from './AppLink';
import { usePathname } from 'next/navigation';
import { Search } from 'lucide-react';
import type { ApiTable } from '../types/table';
import NukeDbDialog from './NukeDbDialog';
import SettingsDialog from './SettingsDialog';
import ThemeDialog from './ThemeDialog';
import AboutDialog from './AboutDialog';
import { TABLE_BAR_SLOT_ID } from './tableBarSlot';
import AccessMark from './AccessMark';
import ShareButton from './ShareButton';
import ToolbarPins from './ToolbarPins';
import { useMenuFilter } from './MenuFilter';
import { useAppCommands } from '../hooks/useAppCommands';
import { commandHint } from './tree-table/tableCommands';
import { installTapSound } from '../services/tapSound';
import { askToSignIn, signOut, useSession } from '../services/auth';
import { allows } from '../services/access';
import { useAccessOfTable } from '../services/knownAccess';
import { toast } from 'sonner';
import { showProblem } from './problemToast';
import { BOARD_CLASS_ID } from '../services/boards';
import { tablePath } from '../services/nodeAddress';
import { TABLES_REGISTRY } from '../services/sharing';

type Props = {
  tableId?: string;
  title?: string;
  tables?: ApiTable[];
  /** Whether it is a table that people are given access to (not a list that everyone has). */
  isShareable?: boolean;
  onAddTable?: () => void;
  onAddColumn?: () => void;
  onOpenSearch?: () => void;
  onShowAllTables?: () => void;
  onRenameTable?: (id: string, title: string) => void;
  onNukeUserData?: () => Promise<void>;
  onNukeDb?: () => Promise<void>;
  onToggleChat?: () => void;
  chatOpen?: boolean;
  backHref?: string;
  backLabel?: string;
};

const TABLE_IMPLS = [
  { href: '/',         label: 'Custom TreeTable' },
  { href: '/tanstack', label: 'TanStack Table' },
];

export default function TableToolbar({
  tableId, title, tables = [], isShareable = false, onAddTable, onAddColumn, onOpenSearch, onShowAllTables, onRenameTable,
  onNukeUserData, onNukeDb, onToggleChat, chatOpen, backHref, backLabel,
}: Props) {
  const path = usePathname();
  const current = tableId ? tables.find((t) => t.id === tableId) : undefined;
  const displayTitle = title ?? current?.title ?? (tableId === 'tables' ? 'Tables' : tableId) ?? 'Table';
  const myAccess = useAccessOfTable(tableId ?? '');
  const canRename = !!tableId && !!onRenameTable && allows(myAccess, 'edit');
  // Everything of everyone: only for the owner of the list of tables (who is known to be: where that list is read).
  const ownsEverything = useAccessOfTable('tables') === 'owner';
  const hasTableActions = !!(onAddTable || onAddColumn || onShowAllTables || tables.length > 0);

  const [menuOpen, setMenuOpen]         = useState(false);
  const session = useSession();
  const [nukeUserDataOpen, setNukeUserDataOpen] = useState(false);
  const [nukeOpen, setNukeOpen]         = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [themesOpen, setThemesOpen]     = useState(false);
  const [aboutOpen, setAboutOpen]       = useState(false);
  useEffect(() => installTapSound(), []);
  useAppCommands((command) => {
    if (command === 'settings') setSettingsOpen(true);
    else if (command === 'chat') onToggleChat?.();
    else setMenuOpen((open) => !open);
  });
  const [editing, setEditing]       = useState(false);
  const [titleDraft, setTitleDraft] = useState(displayTitle);

  useEffect(() => {
    if (!editing) setTitleDraft(displayTitle);
  }, [displayTitle, editing]);

  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const filter = useMenuFilter(menuRef, { enabled: menuOpen, resetKey: menuOpen, onClose: () => setMenuOpen(false) });
  // Opened with a mouse or keyboard: typing goes straight into the search (touch: only when the box is tapped).
  useEffect(() => {
    if (!menuOpen || window.matchMedia('(pointer: coarse)').matches) return;
    const timer = window.setTimeout(() => menuRef.current?.querySelector<HTMLInputElement>('.menu-search input')?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [menuOpen]);

  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({ display: 'none' });
  useLayoutEffect(() => {
    if (!menuOpen || !btnRef.current) { setDropdownStyle({ display: 'none' }); return; }
    const r = btnRef.current.getBoundingClientRect();
    setDropdownStyle({ position: 'fixed', top: r.bottom + 4, left: r.left });
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (
        !menuRef.current?.contains(e.target as Node) &&
        !btnRef.current?.contains(e.target as Node)
      ) setMenuOpen(false);
    };
    // Escape closes the menu (and nothing else: the table under it doesn't see it); focus goes back to ☰.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape in the search clears it first (SearchField), then closes the menu.
      if (e.target instanceof HTMLInputElement && e.target.closest('.menu-search') && e.target.value) return;
      e.preventDefault();
      e.stopPropagation();
      setMenuOpen(false);
      btnRef.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [menuOpen]);

  const saveTitle = () => {
    setEditing(false);
    if (!tableId || !onRenameTable) return;
    const nextTitle = titleDraft.trim() || tableId;
    if (nextTitle !== displayTitle) onRenameTable(tableId, nextTitle);
  };

  return (
    <>
    <div className="table-toolbar">
      <button
        ref={btnRef}
        type="button"
        className="table-hamburger"
        aria-label="Table menu"
        title={`Table menu (${commandHint('menu')})`}
        onClick={() => setMenuOpen((v) => !v)}
      >
        ☰
      </button>

      {menuOpen && (
        <div ref={menuRef} className="table-dropdown" style={dropdownStyle}>
          {filter.search}
          {session === null && (
            <>
              <div className="menu-section-label">Not signed in</div>
              <button type="button" onClick={() => { setMenuOpen(false); askToSignIn(); }}>
                Sign in
              </button>
              <div className="menu-divider" />
            </>
          )}
          {session && (
            <>
              <div className="menu-section-label" title={session.user.id}>Signed in as {session.user.email ?? 'you'}</div>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  signOut().catch((error: unknown) => showProblem('Sign out failed', error));
                }}
              >
                Sign out
              </button>
              <div className="menu-divider" />
            </>
          )}
          <button type="button" onClick={() => { setMenuOpen(false); setSettingsOpen(true); }}>
            Settings…<span className="menu-shortcut">{commandHint('settings')}</span>
          </button>
          <button type="button" data-keywords="colors colours dark light mode appearance" onClick={() => { setMenuOpen(false); setThemesOpen(true); }}>
            Themes…
          </button>
          <button
            type="button"
            data-keywords="about version build git commit sha"
            onClick={() => { setMenuOpen(false); setAboutOpen(true); }}
          >
            About…
          </button>
          <div className="menu-divider" />
          <div className="table-dropdown-section-label">Table renderer</div>
          {TABLE_IMPLS.map(({ href, label }) => (
            <AppLink
              key={href}
              href={href}
              className={['table-dropdown-link', path === href ? 'menu-active' : ''].filter(Boolean).join(' ')}
              onClick={() => setMenuOpen(false)}
            >
              {label}
            </AppLink>
          ))}

          {hasTableActions && (
            <>
              <div className="menu-divider" />
              {onAddTable && (
                <button type="button" onClick={() => { setMenuOpen(false); onAddTable(); }}>
                  + Add table
                </button>
              )}
              <AppLink href="/b" className="table-dropdown-link" data-keywords="board whiteboard draw miro canvas new" onClick={() => setMenuOpen(false)}>
                + New whiteboard
              </AppLink>
              <AppLink href={tablePath(BOARD_CLASS_ID)} className="table-dropdown-link" data-keywords="boards whiteboards draw miro canvas" onClick={() => setMenuOpen(false)}>
                Whiteboards
              </AppLink>
              {onAddColumn && (
                <button type="button" onClick={() => { setMenuOpen(false); onAddColumn(); }}>
                  + Add column
                </button>
              )}
              {tableId && !backHref && (
                <AppLink
                  href={`/t/${tableId}/columns`}
                  className="table-dropdown-link"
                  data-keywords="columns setup visibility hide show frozen width"
                  onClick={() => setMenuOpen(false)}
                >
                  Columns setup
                </AppLink>
              )}
              {backHref && (
                <AppLink
                  href={backHref}
                  className="table-dropdown-link"
                  onClick={() => setMenuOpen(false)}
                >
                  ← {backLabel ?? 'Back to table'}
                </AppLink>
              )}
              {tables.length > 0 && <div className="menu-divider" />}
              {tables.map((t) => (
                <AppLink
                  key={t.id}
                  href={`/t/${t.id}`}
                  className={['table-dropdown-link', t.id === tableId ? 'menu-active' : ''].filter(Boolean).join(' ')}
                  onClick={() => setMenuOpen(false)}
                >
                  {t.title || t.id}
                </AppLink>
              ))}
              {onShowAllTables && (
                <>
                  <div className="menu-divider" />
                  <button type="button" onClick={() => { setMenuOpen(false); onShowAllTables(); }}>
                    Show all tables
                  </button>
                </>
              )}
              {ownsEverything && onNukeUserData && (
                <>
                  <div className="menu-divider" />
                  <button
                    type="button"
                    className="menu-danger"
                    onClick={() => { setMenuOpen(false); setNukeUserDataOpen(true); }}
                  >
                    NUKE__USER_DATA
                  </button>
                </>
              )}
              {ownsEverything && onNukeDb && (
                <>
                  <div className="menu-divider" />
                  <button
                    type="button"
                    className="menu-danger"
                    onClick={() => { setMenuOpen(false); setNukeOpen(true); }}
                  >
                    NUKE__DB
                  </button>
                </>
              )}
            </>
          )}
          {filter.footer}
        </div>
      )}

      {backHref && (
        <AppLink href={backHref} className="table-back-link" title={backLabel ?? 'Back to table'}>
          ← {backLabel ?? 'Back'}
        </AppLink>
      )}
      {editing && canRename ? (
        <input
          autoFocus
          className="table-title-input"
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter')  saveTitle();
            if (e.key === 'Escape') { setEditing(false); setTitleDraft(displayTitle); }
          }}
        />
      ) : (
        <span
          className="table-title"
          title={canRename ? 'Click to rename' : undefined}
          onClick={() => {
            if (!canRename) return;
            setTitleDraft(displayTitle);
            setEditing(true);
          }}
        >
          {displayTitle}
        </span>
      )}
      <AccessMark mine={myAccess} everyones={current?.public_level} />
      {isShareable && tableId && <ShareButton tableId={TABLES_REGISTRY} rowId={tableId} what="table" name={displayTitle} />}
      {onOpenSearch && (
        <button
          type="button"
          className="table-search-button"
          aria-label="Open table search"
          title="Search table (Ctrl Alt F)"
          onClick={onOpenSearch}
        >
          <Search aria-hidden="true" size={15} strokeWidth={2} />
        </button>
      )}
      {onToggleChat && (
        <button
          type="button"
          className={['table-search-button', chatOpen ? 'table-chat-btn--active' : ''].filter(Boolean).join(' ')}
          aria-label={chatOpen ? 'Close chat' : 'Open chat'}
          title={`Chat with AI (${commandHint('chat')})`}
          onClick={onToggleChat}
        >
          💬
        </button>
      )}
      <div id={TABLE_BAR_SLOT_ID} className="table-bar-slot" />
      <ToolbarPins />
    </div>
    {nukeUserDataOpen && onNukeUserData && (
      <NukeDbDialog
        confirmationPhrase="NUKE__USER_DATA"
        title="Delete all user data?"
        description={
          <p>
            This will permanently delete <strong>all rows, remarks, flags, hidden rows/columns,
            and custom column values</strong> across all configured databases.
            The schema (tables and column definitions) will be preserved. There is no undo.
          </p>
        }
        buttonLabel="NUKE USER DATA"
        onConfirm={() => { setNukeUserDataOpen(false); onNukeUserData(); }}
        onCancel={() => setNukeUserDataOpen(false)}
      />
    )}
    {nukeOpen && onNukeDb && (
      <NukeDbDialog
        confirmationPhrase="NUKE__ALL_DB"
        title="Nuke entire database?"
        description={
          <p>
            This will permanently delete <strong>all tables, columns, rows, remarks, flags</strong>,
            and every other record across <strong>all configured databases</strong>. There is no undo.
          </p>
        }
        onConfirm={() => { setNukeOpen(false); onNukeDb(); }}
        onCancel={() => setNukeOpen(false)}
      />
    )}
    {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    {themesOpen && <ThemeDialog onClose={() => setThemesOpen(false)} />}
    <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
  </>
  );
}
