'use client';

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useClampedMenuPosition } from '../hooks/useClampedMenuPosition';
import { ITEM_SELECTOR, useMenuKeyboard } from '../hooks/useMenuKeyboard';
import FlagSubmenu from './FlagSubmenu';
import type { ApiRemark, CellTarget, RemarkTarget, RowClass } from '../types/table';
import { colType, colFilterParam, colFilterPlaceholder, type ColType } from '../utils/columnFilters';

type Column = { id: string; label: string; readOnly?: boolean; isFrozen?: boolean; filterType?: ColType | null; subColumns?: Column[]; matrix?: unknown; types?: string[] };

// ── Discriminated props ────────────────────────────────────────────────────────

type BaseProps = {
  anchor: { top: number; left: number };
  focusOnOpen?: boolean;
  cellFlags: Record<string, string>;
  cellRemarks: Record<string, ApiRemark[]>;       // key: `${rowId}:${colId}` (rowId='' for headers)
  onFlagsChange: (toSet: Record<string, string>, toDelete: string[]) => void;
  onSaveRemark: (
    targets: RemarkTarget[],
    kind: 'note' | 'comment',
    body: string,
    existingId: string | null,
  ) => void;
  onClose: () => void;
  availableClasses: RowClass[];
};

export type HeaderMenuProps = BaseProps & {
  kind: 'header';
  column: Column;
  mode: 'menu' | 'flag' | 'note' | 'comment';
  isLeaf: boolean;
  allColsToHide: string[];
  sort: { col: string; dir: 'asc' | 'desc' };
  filters: Record<string, string>;
  filterDraft: Record<string, string>;
  setFilterDraft: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  draftText: string;
  setDraftText: (v: string) => void;
  onSetMode:    (m: 'menu' | 'flag' | 'note' | 'comment') => void;
  onSort:       (col: string, dir: 'asc' | 'desc') => void;
  onApplyFilter:(colId: string) => void;
  onClearFilter:(colId: string) => void;
  onHide:             (ids: string[]) => void;
  onMoveToLeftEdge?:  (colIds: string[]) => void;
  onAddColClick:(colId: string) => void;
  onToggleFrozen?: (colId: string, next: boolean) => void;
  onDeleteCol:    (colId: string) => void;
  onUngroup?:     (groupId: string) => void;
  onProperties?:  (colId: string) => void;
};

export type CellMenuProps = BaseProps & {
  kind: 'cell';
  targets: CellTarget[];
  mode: 'menu' | 'note' | 'comment' | 'flag';
  draftText: string;
  setDraftText: (v: string) => void;
  onSetMode:    (m: 'menu' | 'note' | 'comment' | 'flag') => void;
  onOpenTarget?: (target: CellTarget) => void;
  /** Open the target row as its own table (e.g. a class → table of its instances). */
  onOpenRowAsTable?: () => void;
  /** Object actions the row's class enables (e.g. "Render audiobook (Voicebox)"). */
  rowActions?: { id: string; label: string; run: () => void }[];
  onHideCols:   (colIds: string[]) => void;
  onHideRows:   (rowIds: string[]) => void;
  /** Show the target node's properties (last item, as in Windows). */
  onShowProperties?: () => void;
};

export type ContextMenuProps = HeaderMenuProps | CellMenuProps;

// ── Filter ─────────────────────────────────────────────────────────────────────

/**
 * Shows only the menu's actions whose label contains `query` (section labels and dividers step aside while
 * filtering); returns how many match. Works on the rendered items, so every menu built from buttons can use it.
 */
function useMenuFilter(menuRef: RefObject<HTMLElement | null>, query: string): number {
  const [matches, setMatches] = useState(-1);
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const needle = query.trim().toLocaleLowerCase();
    let count = 0;
    for (const element of Array.from(menu.children) as HTMLElement[]) {
      if (element.classList.contains('menu-search') || element.classList.contains('menu-search-empty')) continue;
      if (element.tagName === 'BUTTON') {
        const match = !needle || (element.textContent ?? '').toLocaleLowerCase().includes(needle);
        element.hidden = !match;
        if (match) count++;
      } else {
        element.hidden = Boolean(needle);
      }
    }
    setMatches(count);
  });
  return matches;
}

/** The filter box at the top of a menu: Enter runs the first match, ↓ moves into the list. */
function MenuSearch({ value, onChange, inputRef, menuRef, onClose }: {
  value: string;
  onChange: (value: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  menuRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const firstMatch = () => menuRef.current?.querySelector<HTMLButtonElement>(`:scope > ${ITEM_SELECTOR}`);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      firstMatch()?.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      firstMatch()?.focus({ preventScroll: true });
    } else if (e.key === 'Escape' && value) {
      e.preventDefault();
      e.stopPropagation();
      onChange('');
    } else if (e.key === 'Escape') {
      onClose();
    }
  };
  return (
    <div className="menu-search" onClick={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        type="search"
        enterKeyHint="go"
        autoComplete="off"
        placeholder="Search actions…"
        aria-label="Search actions"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

// ── Unified component ──────────────────────────────────────────────────────────

export default function ContextMenu(props: ContextMenuProps) {
  const { anchor, cellFlags, cellRemarks, onFlagsChange, onSaveRemark, onClose, availableClasses } = props;
  const { ref: menuRef, style: menuStyle } = useClampedMenuPosition(anchor, props.kind === 'header' ? 'end' : 'start');

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  // Searchable: typing (or tapping the box) filters the actions. Touch screens don't focus the box on open, so
  // the on-screen keyboard only comes up when asked for (the menu then fits above it).
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const filtering = props.mode === 'menu';
  const matches = useMenuFilter(menuRef, filtering ? query : '');
  useEffect(() => { setQuery(''); }, [props.mode, anchor.top, anchor.left]);

  // Keyboard-first: the first item gets focus whenever the menu shows its list of actions; typing filters.
  const handleMenuKeyDown = useMenuKeyboard(menuRef, {
    focusOnOpen: props.mode === 'menu',
    focusKey: `${anchor.top}:${anchor.left}:${props.mode}`,
    onTypeToFilter: filtering ? (character) => {
      setQuery((previous) => previous + character);
      searchRef.current?.focus({ preventScroll: true });
    } : undefined,
  });

  if (typeof document === 'undefined') return null;

  let content: React.ReactNode;

  // ── Header content ─────────────────────────────────────────────────────────

  if (props.kind === 'header') {
    const {
      column, mode, isLeaf, allColsToHide,
      sort, filters, filterDraft, setFilterDraft,
      draftText, setDraftText,
      onSetMode, onSort, onApplyFilter, onClearFilter,
      onHide, onMoveToLeftEdge, onAddColClick, onToggleFrozen, onDeleteCol, onUngroup, onProperties,
    } = props;

    const flagKey    = `header:${column.id}`;
    const remarkKey  = `0:${column.id}`;
    const targets: RemarkTarget[] = [{ row_id: '', column_id: column.id }];
    const existingNote    = cellRemarks[remarkKey]?.find((r) => r.kind === 'note');
    const existingComment = cellRemarks[remarkKey]?.find((r) => r.kind === 'comment');
    const colHasFilter = () => { const p = colFilterParam(column); return !!p && !!filters[p]; };

    content = mode === 'flag' ? (
      <FlagSubmenu
        flagKeys={[flagKey]}
        cellFlags={cellFlags}
        onFlagsChange={onFlagsChange}
        onClose={onClose}
        onBack={() => onSetMode('menu')}
        availableClasses={availableClasses}
      />
    ) : (mode === 'note' || mode === 'comment') ? (
      <div className="menu-add-col" onClick={(e) => e.stopPropagation()}>
        <textarea
          autoFocus
          rows={3}
          placeholder={mode === 'note' ? 'Note…' : 'Comment…'}
          value={draftText}
          onChange={(e) => setDraftText(e.target.value)}
        />
        <div className="menu-add-col-actions">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const existing = mode === 'note' ? existingNote : existingComment;
              onSaveRemark(targets, mode, draftText, existing?.id ?? null);
              onClose();
            }}
          >
            Save
          </button>
          <button type="button" onClick={(e) => { e.stopPropagation(); onSetMode('menu'); }}>
            Back
          </button>
        </div>
      </div>
    ) : (
      <>
        {isLeaf && !column.matrix && !column.types?.includes('triangular') && (
          <>
            <div className="menu-section-label">Sort</div>
            <button
              type="button"
              className={sort.col === column.id && sort.dir === 'asc' ? 'menu-active' : ''}
              onClick={(e) => { e.stopPropagation(); onSort(column.id, 'asc'); }}
            >
              ↑ Ascending
            </button>
            <button
              type="button"
              className={sort.col === column.id && sort.dir === 'desc' ? 'menu-active' : ''}
              onClick={(e) => { e.stopPropagation(); onSort(column.id, 'desc'); }}
            >
              ↓ Descending
            </button>
            {isLeaf && colFilterParam(column) && (
              <>
                <div className="menu-divider" />
                <div className="menu-section-label">Filter</div>
                <div className="menu-filter">
                  <input
                    type={colType(column) === 'numeric' ? 'number' : 'text'}
                    placeholder={colFilterPlaceholder(column)}
                    value={filterDraft[column.id] ?? ''}
                    onChange={(e) =>
                      setFilterDraft((prev) => ({ ...prev, [column.id]: e.target.value }))
                    }
                    onKeyDown={(e) => { if (e.key === 'Enter') onApplyFilter(column.id); }}
                    onClick={(e) => e.stopPropagation()}
                  />
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onApplyFilter(column.id); }}
                  >
                    Apply
                  </button>
                </div>
                {colHasFilter() && (
                  <button
                    type="button"
                    className="menu-clear-filter"
                    onClick={(e) => { e.stopPropagation(); onClearFilter(column.id); }}
                  >
                    ✕ Clear filter
                  </button>
                )}
              </>
            )}
          </>
        )}
        <div className="menu-divider" />
        <>
          {!column.readOnly && isLeaf && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onDeleteCol(column.id); }}
            >
              Delete column
            </button>
          )}
          {!isLeaf && onUngroup && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onUngroup(column.id); }}
            >
              Ungroup
            </button>
          )}
          {onProperties && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onProperties(column.id); onClose(); }}
            >
              Column properties…
            </button>
          )}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onAddColClick(column.id); }}
          >
            + New column
          </button>
          {isLeaf && onToggleFrozen && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onToggleFrozen(column.id, !column.isFrozen); onClose(); }}
            >
              {column.isFrozen ? 'Unfreeze column' : 'Freeze column'}
            </button>
          )}
          {allColsToHide.length > 0 && (
            <>
              <div className="menu-divider" />
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onHide(allColsToHide); }}
              >
                {allColsToHide.length > 1
                  ? `Hide ${allColsToHide.length} columns`
                  : isLeaf ? 'Hide column' : 'Hide group'}
              </button>
              {onMoveToLeftEdge && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onMoveToLeftEdge(allColsToHide); onClose(); }}
                >
                  {allColsToHide.length > 1
                    ? `Move ${allColsToHide.length} columns to left edge`
                    : 'Move column to left edge'}
                </button>
              )}
            </>
          )}
        </>
        <div className="menu-divider" />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSetMode('note');
            setDraftText(existingNote?.body ?? '');
          }}
        >
          {existingNote ? 'Edit note' : 'Add note'}
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSetMode('comment');
            setDraftText(existingComment?.body ?? '');
          }}
        >
          {existingComment ? 'Edit comment' : 'Add comment'}
        </button>
        <div className="menu-divider" />
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onSetMode('flag'); }}
        >
          {cellFlags[flagKey] ? `Flag: ${cellFlags[flagKey]} →` : 'Flag →'}
        </button>
      </>
    );

  // ── Cell content ───────────────────────────────────────────────────────────

  } else {
    const {
      targets, mode, draftText,
      setDraftText, onSetMode,
      onOpenTarget, onOpenRowAsTable, rowActions, onHideCols, onHideRows, onShowProperties,
    } = props;

    const n = targets.length;
    const isSingle = n === 1;
    const firstKey = `${targets[0].rowId}:${targets[0].colId}`;
    const colsToHide = [...new Set(targets.map((t) => t.colId))];
    const rowsToHide = [...new Set(targets.map((t) => t.rowId))].filter((id) => id !== '');
    const remarkTargets: RemarkTarget[] = targets.map((t) => ({ row_id: t.rowId, column_id: t.colId }));

    const existingNote    = isSingle ? cellRemarks[firstKey]?.find((r) => r.kind === 'note')    : undefined;
    const existingComment = isSingle ? cellRemarks[firstKey]?.find((r) => r.kind === 'comment') : undefined;

    content = (
      <>
        {mode === 'menu' && (
          <>
            {isSingle
              ? <div className="menu-section-label" style={{ paddingTop: 6 }}>{targets[0].colId}</div>
              : <div className="menu-section-label" style={{ paddingTop: 6 }}>{n} cells selected</div>
            }
            {isSingle && onOpenTarget && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenTarget(targets[0]);
                  onClose();
                }}
              >
                Open
              </button>
            )}
            {isSingle && onOpenRowAsTable && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenRowAsTable();
                  onClose();
                }}
              >
                Open as table
              </button>
            )}
            {isSingle && rowActions?.map((action) => (
              <button
                key={action.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  action.run();
                  onClose();
                }}
              >
                {action.label}
              </button>
            ))}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSetMode('note');
                setDraftText(existingNote?.body ?? '');
              }}
            >
              {isSingle
                ? (existingNote ? 'Edit note' : 'Add note')
                : `Add note to ${n} cells`}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSetMode('comment');
                setDraftText(existingComment?.body ?? '');
              }}
            >
              {isSingle
                ? (existingComment ? 'Edit comment' : 'Add comment')
                : `Comment ${n} cells`}
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onSetMode('flag'); }}
            >
              {isSingle
                ? (cellFlags[firstKey] ? `Flag: ${cellFlags[firstKey]}` : 'Flag cell')
                : `Flag ${n} cells`}
            </button>
            {colsToHide.length > 0 && (
              <>
                <div className="menu-divider" />
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onHideCols(colsToHide); onClose(); }}
                >
                  {colsToHide.length === 1 ? 'Hide column' : `Hide ${colsToHide.length} columns`}
                </button>
              </>
            )}
            {rowsToHide.length > 0 && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onHideRows(rowsToHide); onClose(); }}
              >
                {rowsToHide.length === 1 ? 'Hide row' : `Hide ${rowsToHide.length} rows`}
              </button>
            )}
            {isSingle && onShowProperties && (
              <>
                <div className="menu-divider" />
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onShowProperties(); onClose(); }}
                >
                  Properties
                </button>
              </>
            )}
          </>
        )}
        {mode === 'flag' && (
          <FlagSubmenu
            flagKeys={targets.map(({ rowId, colId }) => `${rowId}:${colId}`)}
            cellFlags={cellFlags}
            onFlagsChange={onFlagsChange}
            onClose={onClose}
            onBack={() => onSetMode('menu')}
            availableClasses={availableClasses}
          />
        )}
        {(mode === 'note' || mode === 'comment') && (
          <div className="menu-add-col" onClick={(e) => e.stopPropagation()}>
            <textarea
              autoFocus
              rows={3}
              placeholder={mode === 'note' ? 'Note…' : 'Comment…'}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
            />
            <div className="menu-add-col-actions">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const existing = mode === 'note' ? existingNote : existingComment;
                  onSaveRemark(remarkTargets, mode, draftText, existing?.id ?? null);
                  onClose();
                }}
              >
                Save
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onSetMode('menu'); }}
              >
                Back
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return createPortal(
    <div
      ref={menuRef}
      className="context-menu"
      style={menuStyle}
      role="menu"
      tabIndex={-1}
      onKeyDown={handleMenuKeyDown}
    >
      {filtering && <MenuSearch value={query} onChange={setQuery} inputRef={searchRef} menuRef={menuRef} onClose={onClose} />}
      {content}
      {filtering && matches === 0 && <div className="menu-search-empty">No action matches “{query.trim()}”.</div>}
    </div>,
    document.body,
  );
}
