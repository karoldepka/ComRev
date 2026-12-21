'use client';

import MenuIcon from './MenuIcon';
import { ArrowDownWideNarrow, ArrowLeftToLine, ArrowRight, ArrowUpNarrowWide, Columns3, EyeOff, FilterX, Flag, Info, Hash, MessageSquare, Palette, Plus, ShieldCheck, Snowflake, StickyNote, Table2, X, Zap } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ColumnOptionKey } from '../services/viewColumnOptions';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useClampedMenuPosition } from '../hooks/useClampedMenuPosition';
import { useMenuKeyboard } from '../hooks/useMenuKeyboard';
import FlagSubmenu from './FlagSubmenu';
import CellEditor from './CellEditor';
import { useMenuFilter } from './MenuFilter';
import type { ApiRemark, CellTarget, RemarkTarget, RowClass } from '../types/table';
import { remarkQuoteOn } from './tree-table/remarkQuotes';
import { colType, colFilterParam, colFilterPlaceholder, type ColType } from '../utils/columnFilters';
import { isSortableColumn } from './tree-table/columns';

type Column = { id: string; label: string; readOnly?: boolean; isFrozen?: boolean; filterType?: ColType | null; subColumns?: Column[]; matrix?: unknown; types?: string[]; formula?: string };

// ── Discriminated props ────────────────────────────────────────────────────────

/** An entry of a cell's menu given by the table (outliner commands, history, object actions). */
type MenuAction = { id: string; label: string; icon?: LucideIcon; run: () => void };

/** One such entry: runs it, then closes the menu. */
function ActionButton({ action, onClose }: { action: MenuAction; onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        action.run();
        onClose();
      }}
    >
      <MenuIcon icon={action.icon ?? Zap} />{action.label}
    </button>
  );
}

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
  /** A group column: a new column goes into it. */
  isGroup: boolean;
  allColsToHide: string[];
  sort: { col: string; dir: 'asc' | 'desc' };
  filters: Record<string, string>;
  filterDraft: Record<string, string>;
  setFilterDraft: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  draftText: string;
  setDraftText: (v: string) => void;
  onSetMode:    (m: 'menu' | 'flag' | 'note' | 'comment') => void;
  onSort:       (col: string, dir: 'asc' | 'desc') => void;
  /** The sort's further levels ("then by", services/sortLevels.ts). */
  thenBy?: readonly { col: string; dir: 'asc' | 'desc' }[];
  /** Sorts also by the column where the levels before tie; undefined in manual order (nothing to break ties of). */
  onThenBy?: (col: string, dir: 'asc' | 'desc') => void;
  /** Stops sorting by the column (the next level becomes the first). */
  onRemoveSort?: (col: string) => void;
  onApplyFilter:(colId: string) => void;
  onClearFilter:(colId: string) => void;
  onHide:             (ids: string[]) => void;
  onMoveToLeftEdge?:  (colIds: string[]) => void;
  onAddColClick:(colId: string) => void;
  onToggleFrozen?: (colId: string, next: boolean) => void;
  onDeleteCol:    (colId: string) => void;
  onProperties?:  (colId: string) => void;
  /** Edit the column's validation rule (leaf columns of a view). */
  onValidationRule?: (colId: string) => void;
  /** Edit a setting of the column in the view: the colors of its cells by their values, its number format (leaf columns of a view). */
  onColumnOption?: (key: ColumnOptionKey, colId: string) => void;
  /** The column has color rules / a number format (their entries are then not rare ones). */
  hasColorRules?: boolean;
  hasNumberFormat?: boolean;
  /** Open the Columns setup view for this table. */
  onOpenColumnsSetup?: () => void;
  /** Reference columns: open a searchable list of the nodes the column can refer to, to keep rows of those. */
  onChooseFilterNodes?: (colId: string, anchor: { top: number; left: number }) => void;
  /** Reference columns: the names of the nodes the filter keeps now. */
  filterNodesSummary?: string;
};

export type CellMenuProps = BaseProps & {
  kind: 'cell';
  targets: CellTarget[];
  /** A column's name, as on screen (the menu's heading names the cell's column, never its id). */
  columnLabel: (columnId: string) => string;
  mode: 'menu' | 'note' | 'comment' | 'flag';
  draftText: string;
  setDraftText: (v: string) => void;
  onSetMode:    (m: 'menu' | 'note' | 'comment' | 'flag') => void;
  onOpenTarget?: (target: CellTarget) => void;
  /** Open the target row as its own table (e.g. a class → table of its instances). */
  onOpenRowAsTable?: () => void;
  /** Object actions the row's class enables (e.g. "Render audiobook (Voicebox)"). */
  rowActions?: MenuAction[];
  /** Shown last, after Properties (e.g. the history of the cell and of the node). */
  endActions?: MenuAction[];
  onHideCols:   (colIds: string[]) => void;
  onHideRows:   (rowIds: string[]) => void;
  /** Show the target node's properties (last item, as in Windows). */
  onShowProperties?: () => void;
};

export type ContextMenuProps = HeaderMenuProps | CellMenuProps;

// ── Unified component ──────────────────────────────────────────────────────────

/**
 * A note or comment being written: the cell editor (rich text, pasted images and links, Enter saves, Shift+Enter
 * a new line), under the text it is about when it quotes one. Focused once the menu shows (it opens hidden while
 * it measures where it fits, and a hidden field can't take focus).
 */
function RemarkEditor({ kind, quote, draftText, setDraftText, onSave, onBack }: {
  kind: 'note' | 'comment';
  quote?: string;
  draftText: string;
  setDraftText: (text: string) => void;
  onSave: () => void;
  onBack: () => void;
}) {
  return (
    <div className="menu-add-col" onClick={(e) => e.stopPropagation()}>
      {quote && <blockquote className="remark-quote" title="The text this is about">{quote}</blockquote>}
      <CellEditor
        value={draftText}
        className="remark-cell-editor"
        aria-label={kind === 'note' ? 'Note' : 'Comment'}
        placeholder={kind === 'note' ? 'Note…' : 'Comment…'}
        onInput={setDraftText}
        onCommit={onSave}
        // Escape closes the whole menu (its own key handler).
        onCancel={() => {}}
        onPrepared={(element) => requestAnimationFrame(() => element.focus({ preventScroll: true }))}
      />
      <div className="menu-add-col-actions">
        <button type="button" onClick={(e) => { e.stopPropagation(); onSave(); }}>Save</button>
        <button type="button" onClick={(e) => { e.stopPropagation(); onBack(); }}>Back</button>
      </div>
    </div>
  );
}

export default function ContextMenu(props: ContextMenuProps) {
  const { anchor, cellFlags, cellRemarks, onFlagsChange, onSaveRemark, onClose, availableClasses } = props;
  const { ref: menuRef, style: menuStyle } = useClampedMenuPosition(anchor, props.kind === 'header' ? 'end' : 'start');

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  // Searchable while it lists actions (not in a note or flag submenu).
  const filter = useMenuFilter(menuRef, {
    enabled: props.mode === 'menu',
    resetKey: `${anchor.top}:${anchor.left}:${props.mode}`,
    onClose,
  });

  // Keyboard-first: the first item gets focus whenever the menu shows its list of actions; typing filters.
  const handleMenuKeyDown = useMenuKeyboard(menuRef, {
    focusOnOpen: props.mode === 'menu',
    focusKey: `${anchor.top}:${anchor.left}:${props.mode}`,
    onTypeToFilter: filter.onTypeToFilter,
  });

  if (typeof document === 'undefined') return null;

  let content: React.ReactNode;

  // ── Header content ─────────────────────────────────────────────────────────

  if (props.kind === 'header') {
    const {
      column, mode, isLeaf, isGroup, allColsToHide,
      sort, filters, filterDraft, setFilterDraft,
      draftText, setDraftText,
      onSetMode, onSort, thenBy = [], onThenBy, onRemoveSort, onApplyFilter, onClearFilter,
      onHide, onMoveToLeftEdge, onAddColClick, onToggleFrozen, onDeleteCol, onProperties, onValidationRule, onColumnOption, hasColorRules, hasNumberFormat, onOpenColumnsSetup,
      onChooseFilterNodes, filterNodesSummary,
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
      <RemarkEditor
        kind={mode}
        draftText={draftText}
        setDraftText={setDraftText}
        onSave={() => {
          const existing = mode === 'note' ? existingNote : existingComment;
          onSaveRemark(targets, mode, draftText, existing?.id ?? null);
          onClose();
        }}
        onBack={() => onSetMode('menu')}
      />
    ) : (
      <>
        {isLeaf && column.formula && (
          <div
            className="menu-section-label"
            data-search-name="Calculated: no sort or filter yet"
            title="The server sorts and filters page by page, and calculated values exist only on screen."
          >
            Calculated: no sort or filter yet
          </div>
        )}
        {isSortableColumn(column, isLeaf) && (
          <>
            <div className="menu-section-label">Sort</div>
            <button
              type="button"
              className={sort.col === column.id && sort.dir === 'asc' ? 'menu-active' : ''}
              onClick={(e) => { e.stopPropagation(); onSort(column.id, 'asc'); }}
            >
              <MenuIcon icon={ArrowUpNarrowWide} />Ascending
            </button>
            <button
              type="button"
              className={sort.col === column.id && sort.dir === 'desc' ? 'menu-active' : ''}
              onClick={(e) => { e.stopPropagation(); onSort(column.id, 'desc'); }}
            >
              <MenuIcon icon={ArrowDownWideNarrow} />Descending
            </button>
            {onThenBy && sort.col !== column.id && (['asc', 'desc'] as const).map((dir) => {
              const active = thenBy.some((level) => level.col === column.id && level.dir === dir);
              return (
                <button
                  key={dir}
                  type="button"
                  data-rare={thenBy.some((level) => level.col === column.id) ? undefined : 'true'}
                  className={active ? 'menu-active' : ''}
                  title="Sort by this column where the columns sorted by before have equal values"
                  onClick={(e) => { e.stopPropagation(); onThenBy(column.id, dir); }}
                >
                  <MenuIcon icon={dir === 'asc' ? ArrowUpNarrowWide : ArrowDownWideNarrow} />Then by {dir === 'asc' ? 'ascending' : 'descending'}
                </button>
              );
            })}
            {onRemoveSort && (sort.col === column.id || thenBy.some((level) => level.col === column.id)) && (
              <button type="button" onClick={(e) => { e.stopPropagation(); onRemoveSort(column.id); }}>
                <MenuIcon icon={X} />Remove from sort
              </button>
            )}
            {isLeaf && colFilterParam(column) && (
              <>
                <div className="menu-divider" />
                <div className="menu-section-label">Filter</div>
                {colType(column) === 'reference' ? (
                  <div className="menu-filter" data-search-name="Filter" data-keywords="keep rows refer nodes choose">
                    <button
                      type="button"
                      className="menu-filter-choose"
                      title="Keep only rows that refer to the nodes you choose"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        onChooseFilterNodes?.(column.id, { top: rect.bottom + 4, left: rect.left });
                      }}
                    >
                      {filterNodesSummary || 'Choose…'}
                    </button>
                  </div>
                ) : (
                  <div className="menu-filter" data-search-name="Filter" data-keywords="keep rows matching contains value">
                    <span className="menu-filter-field">
                      <input
                        type={colType(column) === 'numeric' ? 'number' : 'text'}
                        placeholder={colFilterPlaceholder(column)}
                        value={filterDraft[column.id] ?? ''}
                        onChange={(e) =>
                          setFilterDraft((prev) => ({ ...prev, [column.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') onApplyFilter(column.id);
                          // Escape clears first (and the filter with it), then closes the menu.
                          if (e.key === 'Escape' && (filterDraft[column.id] || colHasFilter())) {
                            e.preventDefault();
                            e.stopPropagation();
                            onClearFilter(column.id);
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                      {(filterDraft[column.id] || colHasFilter()) && (
                        <button
                          type="button"
                          className="menu-filter-clear"
                          aria-label="Clear the filter"
                          title="Clear the filter (Esc)"
                          onClick={(e) => {
                            e.stopPropagation();
                            onClearFilter(column.id);
                            (e.currentTarget.previousElementSibling as HTMLInputElement | null)?.focus();
                          }}
                        >
                          <X size={14} aria-hidden />
                        </button>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onApplyFilter(column.id); }}
                    >
                      Apply
                    </button>
                  </div>
                )}
                {colHasFilter() && (
                  <button
                    type="button"
                    className="menu-clear-filter"
                    onClick={(e) => { e.stopPropagation(); onClearFilter(column.id); }}
                  >
                    <MenuIcon icon={FilterX} />Clear filter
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
              <MenuIcon icon={X} />Delete column
            </button>
          )}
          {onProperties && (
            <button
              type="button"
              data-rare="true"
              onClick={(e) => { e.stopPropagation(); onProperties(column.id); onClose(); }}
            >
              <MenuIcon icon={Info} />Column properties…
            </button>
          )}
          {onValidationRule && (
            <button
              type="button"
              data-rare="true"
              onClick={(e) => { e.stopPropagation(); onValidationRule(column.id); onClose(); }}
            >
              <MenuIcon icon={ShieldCheck} />Validation rule…
            </button>
          )}
          {onColumnOption && (
            <>
              <button
                type="button"
                data-rare={hasColorRules ? undefined : 'true'}
                onClick={(e) => { e.stopPropagation(); onColumnOption('column_colors', column.id); onClose(); }}
              >
                <MenuIcon icon={Palette} />Color cells…
              </button>
              <button
                type="button"
                data-rare={hasNumberFormat ? undefined : 'true'}
                onClick={(e) => { e.stopPropagation(); onColumnOption('column_formats', column.id); onClose(); }}
              >
                <MenuIcon icon={Hash} />Number format…
              </button>
            </>
          )}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onAddColClick(column.id); }}
          >
            <MenuIcon icon={Plus} />{isGroup ? 'New Sub-Column' : 'New column'}
          </button>
          {isLeaf && onToggleFrozen && (
            <button
              type="button"
              data-rare={column.isFrozen ? undefined : 'true'}
              onClick={(e) => { e.stopPropagation(); onToggleFrozen(column.id, !column.isFrozen); onClose(); }}
            >
              <MenuIcon icon={Snowflake} />{column.isFrozen ? 'Unfreeze column' : 'Freeze column'}
            </button>
          )}
          {allColsToHide.length > 0 && (
            <>
              <div className="menu-divider" />
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onHide(allColsToHide); }}
              >
                <MenuIcon icon={EyeOff} />{allColsToHide.length > 1
                  ? `Hide ${allColsToHide.length} columns`
                  : isLeaf ? 'Hide column' : 'Hide group'}
              </button>
              {onMoveToLeftEdge && (
                <button
                  type="button"
                  data-rare="true"
                  onClick={(e) => { e.stopPropagation(); onMoveToLeftEdge(allColsToHide); onClose(); }}
                >
                  <MenuIcon icon={ArrowLeftToLine} />{allColsToHide.length > 1
                    ? `Move ${allColsToHide.length} columns to left edge`
                    : 'Move column to left edge'}
                </button>
              )}
            </>
          )}
          {onOpenColumnsSetup && (
            <button
              type="button"
              data-keywords="columns setup visibility hide show"
              onClick={(e) => { e.stopPropagation(); onOpenColumnsSetup(); onClose(); }}
            >
              <MenuIcon icon={Columns3} />Columns setup…
            </button>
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
          <MenuIcon icon={StickyNote} />{existingNote ? 'Edit note' : 'Add note'}
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSetMode('comment');
            setDraftText(existingComment?.body ?? '');
          }}
        >
          <MenuIcon icon={MessageSquare} />{existingComment ? 'Edit comment' : 'Add comment'}
        </button>
        <div className="menu-divider" />
        <button
          type="button"
          data-rare={cellFlags[flagKey] ? undefined : 'true'}
          onClick={(e) => { e.stopPropagation(); onSetMode('flag'); }}
        >
          <MenuIcon icon={Flag} />{cellFlags[flagKey] ? `Flag: ${cellFlags[flagKey]} →` : 'Flag →'}
        </button>
      </>
    );

  // ── Cell content ───────────────────────────────────────────────────────────

  } else {
    const {
      targets, mode, draftText,
      setDraftText, onSetMode,
      onOpenTarget, onOpenRowAsTable, rowActions, endActions, onHideCols, onHideRows, onShowProperties, columnLabel,
    } = props;

    const n = targets.length;
    const isSingle = n === 1;
    const firstKey = `${targets[0].rowId}:${targets[0].colId}`;
    const colsToHide = [...new Set(targets.map((t) => t.colId))];
    const rowsToHide = [...new Set(targets.map((t) => t.rowId))].filter((id) => id !== '');
    const remarkTargets: RemarkTarget[] = targets.map((t) => ({ row_id: t.rowId, column_id: t.colId, quote: t.quote ?? '' }));
    /** The remark on a chunk of the text, when one was selected (else on the whole cell). */
    const quote = isSingle ? targets[0].quote ?? '' : '';
    const remarkOfKind = (kind: 'note' | 'comment') => (isSingle
      ? cellRemarks[firstKey]?.find((r) => r.kind === kind && remarkQuoteOn(r, targets[0].rowId, targets[0].colId) === quote)
      : undefined);

    const existingNote    = remarkOfKind('note');
    const existingComment = remarkOfKind('comment');

    content = (
      <>
        {mode === 'menu' && (
          <>
            {isSingle
              ? <div className="menu-section-label" style={{ paddingTop: 6 }}>{columnLabel(targets[0].colId)}</div>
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
                <MenuIcon icon={ArrowRight} />Open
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
                <MenuIcon icon={Table2} />Open as table
              </button>
            )}
            {isSingle && rowActions?.map((action) => <ActionButton key={action.id} action={action} onClose={onClose} />)}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSetMode('note');
                setDraftText(existingNote?.body ?? '');
              }}
            >
              <MenuIcon icon={StickyNote} />{isSingle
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
              <MenuIcon icon={MessageSquare} />{isSingle
                ? (existingComment ? 'Edit comment' : 'Add comment')
                : `Comment ${n} cells`}
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onSetMode('flag'); }}
            >
              <MenuIcon icon={Flag} />{isSingle
                ? (cellFlags[firstKey] ? `Flag: ${cellFlags[firstKey]}` : 'Flag cell')
                : `Flag ${n} cells`}
            </button>
            {colsToHide.length > 0 && (
              <>
                <div className="menu-divider" />
                <button
                  type="button"
                  data-rare="true"
                  onClick={(e) => { e.stopPropagation(); onHideCols(colsToHide); onClose(); }}
                >
                  <MenuIcon icon={EyeOff} />{colsToHide.length === 1 ? 'Hide column' : `Hide ${colsToHide.length} columns`}
                </button>
              </>
            )}
            {rowsToHide.length > 0 && (
              <button
                type="button"
                data-rare="true"
                onClick={(e) => { e.stopPropagation(); onHideRows(rowsToHide); onClose(); }}
              >
                <MenuIcon icon={EyeOff} />{rowsToHide.length === 1 ? 'Hide row' : `Hide ${rowsToHide.length} rows`}
              </button>
            )}
            {isSingle && onShowProperties && (
              <>
                <div className="menu-divider" />
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onShowProperties(); onClose(); }}
                >
                  <MenuIcon icon={Info} />Properties
                </button>
              </>
            )}
            {isSingle && endActions && endActions.length > 0 && (
              <>
                <div className="menu-divider" />
                {endActions.map((action) => <ActionButton key={action.id} action={action} onClose={onClose} />)}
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
          <RemarkEditor
            kind={mode}
            quote={quote}
            draftText={draftText}
            setDraftText={setDraftText}
            onSave={() => {
              const existing = mode === 'note' ? existingNote : existingComment;
              onSaveRemark(remarkTargets, mode, draftText, existing?.id ?? null);
              onClose();
            }}
            onBack={() => onSetMode('menu')}
          />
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
      {filter.search}
      {content}
      {filter.footer}
    </div>,
    document.body,
  );
}
