'use client';

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useVisibleViewport, type VisibleViewport } from '../hooks/useVisibleViewport';
import SearchFilterPopup, { type SearchFilterItemProps } from './SearchFilterPopup';
import NodeLabel from './NodeLabel';
import type { ClassBadge } from './tree-table/classBadges';
import { LoadingLabel } from './Spinner';
import { coloredStyle } from '../services/themeColors';
import CreateFromSearch, { type ClassChoice } from './CreateFromSearch';
import { useRequiredOf, type RequiredOf } from '../hooks/useRequiredOf';
import { named, searchList } from '../utils/listSearch';

export type PickerItem = {
  id: string;
  label: string;
  /** A node: shown as everywhere else (class icons, then its name as stored, with formatting). */
  node?: { badges: ClassBadge[]; richLabel?: string };
  color?: string | null;
  depth?: number;
  parentId?: string | null;
  /** Where the item sits ("Plan › Q1"): searched too, and shown next to search results. */
  path?: string;
  /** Shown (it may have pickable items under it) but not pickable; the reason is its tooltip. */
  disabled?: boolean;
  disabledReason?: string;
  /** Made in this picker and not saved yet: the class it gets. */
  newClassId?: string;
};

/** Escape belongs to an open picker, not to the dialog under it. */
export const isEscapeForPicker = (event: KeyboardEvent): boolean => event.defaultPrevented || document.querySelector('.item-picker') !== null;

type Props = {
  /** All available items to pick from. */
  items: PickerItem[];
  /** IDs of currently selected items. */
  selectedIds: string[];
  /** Called when user clicks Apply. newItems contains items created within this session. */
  onConfirm: (selectedIds: string[], newItems: PickerItem[]) => void;
  onClose: () => void;
  anchor: { top: number; left: number };
  /** Label shown in the header. */
  title?: string;
  /** If provided, show "Add new" UI with this label and color picker. */
  allowCreate?: boolean;
  /** Create a locally usable item before it is persisted. */
  createItem?: (label: string, color?: string) => PickerItem;
  colorChoices?: string[];
  /** Offers to make what was searched for, as an item of one of these classes (made only when the pick is confirmed). */
  createFromSearch?: {
    classChoices: ClassChoice[];
    createItem: (name: string, classId: string) => PickerItem;
    /** What an item of the class must have besides its name, by name: with any, it is not made here. */
    requiredOf?: RequiredOf;
  };
  /** Single choice: clicking an item confirms it immediately; footer offers Clear instead of Apply. */
  single?: boolean;
  /** Single choice: something must be chosen (no Clear). */
  required?: boolean;
  /** Items are still on their way (shows "Loading…" instead of "nothing here"). */
  loading?: boolean;
  /** Choices about what happens after picking (e.g. "Go to its new place"), shown under the search. */
  options?: React.ReactNode;
  /** What the pick applies to (e.g. the nodes about to be moved), shown under the title. */
  subject?: React.ReactNode;
};

/** What a reference column's picker offers: the same for its cells and wherever else its nodes are picked. */
export type ReferencePickerSetup = Pick<Props, 'single' | 'title' | 'items' | 'createFromSearch'>;

/** A shown row: an item at a place in the tree (`key`: its path there; an item may show more than once). */
type PickerRow = { item: PickerItem; depth: number; key: string; open: boolean; isMatch?: boolean };
type PickerRowContext = {
  selected: ReadonlySet<string>;
  hasChildren: ReadonlySet<string>;
  single: boolean;
  /** The search: marked in the names found. */
  needle: string;
  /** Nothing fits the search as typed: the closest names show. */
  closest: boolean;
  toggleOpen: (row: PickerRow) => void;
  toggle: (id: string) => void;
};

function PickerResult({ item: row, context }: SearchFilterItemProps<PickerRow, PickerRowContext>) {
  const { item } = row;
  const hasChildren = context.hasChildren.has(item.id);
  return (
    <div
      className={item.disabled ? 'item-picker-item item-picker-item--disabled' : 'item-picker-item'}
      style={{ paddingLeft: row.depth * 14 + 2 }}
      title={item.disabled ? item.disabledReason : undefined}
    >
      <button
        type="button"
        className="item-picker-tree-toggle"
        style={{ visibility: hasChildren ? 'visible' : 'hidden' }}
        onClick={(event) => { event.stopPropagation(); context.toggleOpen(row); }}
        aria-label={row.open ? 'Collapse' : 'Expand'}
      >
        {row.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      <input
        type={context.single ? 'radio' : 'checkbox'}
        name={context.single ? 'item-picker-choice' : undefined}
        id={`pick-${row.key}`}
        checked={context.selected.has(item.id)}
        disabled={item.disabled}
        onChange={() => context.toggle(item.id)}
      />
      <label htmlFor={`pick-${row.key}`} className="item-picker-label-wrap">
        {item.color != null ? (
          <span className="row-class-chip" style={coloredStyle(item.color)}>{item.label}</span>
        ) : item.node ? (
          <span className="item-picker-label item-picker-node">
            <NodeLabel title={item.label} richTitle={item.node.richLabel} badges={item.node.badges} needle={row.isMatch ? context.needle : undefined} closest={context.closest} />
          </span>
        ) : (
          <span className="item-picker-label">{item.label}</span>
        )}
        {row.isMatch && item.path && <span className="item-picker-path">{item.path}</span>}
      </label>
    </div>
  );
}

/** Gap kept between the panel and the edges of the visible viewport. */
const EDGE_GAP = 8;
const PANEL_WIDTH = 290;
/** Below this visible height (phone with the keyboard up) a single-choice picker drops its footer: × and tapping outside close it. */
const CRAMPED_HEIGHT = 480;

/**
 * Where the anchored panel goes (desktop; phones get a bottom sheet in CSS): at the anchor, moved up and
 * left as far as needed to stay inside what the user can see, and never taller than that.
 */
function placePanel(anchor: { top: number; left: number }, viewport: VisibleViewport, panelHeight: number): React.CSSProperties {
  const maxHeight = viewport.height - 2 * EDGE_GAP;
  const visibleBottom = viewport.top + viewport.height - EDGE_GAP;
  const top = Math.max(viewport.top + EDGE_GAP, Math.min(anchor.top, visibleBottom - Math.min(panelHeight, maxHeight)));
  const left = Math.max(EDGE_GAP, Math.min(anchor.left, viewport.width - PANEL_WIDTH - EDGE_GAP));
  return { '--picker-top': `${top}px`, '--picker-left': `${left}px`, '--picker-max-height': `${maxHeight}px` } as React.CSSProperties;
}

const DEFAULT_COLORS = [
  '#6366f1', '#f97316', '#16a34a', '#dc2626',
  '#2563eb', '#9333ea', '#d97706', '#0891b2',
];

export default function ItemPicker({
  items,
  selectedIds,
  onConfirm,
  onClose,
  anchor,
  title = 'Pick items',
  allowCreate = false,
  createItem,
  colorChoices = DEFAULT_COLORS,
  createFromSearch,
  single = false,
  required = false,
  loading = false,
  options,
  subject,
}: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set(selectedIds));
  const [search, setSearch] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newColor, setNewColor] = useState(colorChoices[0] ?? '#6366f1');
  const [localItems, setLocalItems] = useState<PickerItem[]>(items);
  const [pendingNew, setPendingNew] = useState<PickerItem[]>([]);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  /** While searching: the result rows opened to show what is under them (by row key; all start closed). */
  const [openSearchRows, setOpenSearchRows] = useState<Set<string>>(new Set());
  const [newItemClassId, setNewItemClassId] = useState<string | null>(null);
  const newItemClass = createFromSearch?.classChoices.find((choice) => choice.id === newItemClassId) ?? createFromSearch?.classChoices[0];
  const newItemRequirements = useRequiredOf(createFromSearch?.requiredOf, newItemClass?.id);
  const panelRef = useRef<HTMLDivElement>(null);

  const viewport = useVisibleViewport();
  const [panelHeight, setPanelHeight] = useState(400);

  // Re-place the panel when its height changes (search narrows the list, items arrive).
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const measure = () => setPanelHeight(panel.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  // Items may arrive after the picker opened (async load); keep items created in this session.
  useEffect(() => {
    setLocalItems((prev) => {
      const created = prev.filter((item) => pendingNew.some((p) => p.id === item.id) && !items.some((i) => i.id === item.id));
      return [...items, ...created];
    });
  }, [items, pendingNew]);

  useEffect(() => {
    // A picker opened from a picker (e.g. the class of a new item) is on top: only the topmost one answers
    // Escape and clicks outside it, so the one under it stays open.
    const isTopmost = () => {
      const open = document.querySelectorAll('.item-picker');
      return open[open.length - 1] === panelRef.current;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isTopmost()) return;
      e.preventDefault(); // used up here: a dialog under the picker stays open
      onClose();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (panelRef.current && isTopmost() && !panelRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [onClose]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, PickerItem[]>();
    for (const item of localItems) {
      const parent = item.parentId ?? null;
      if (!map.has(parent)) map.set(parent, []);
      map.get(parent)!.push(item);
    }
    return map;
  }, [localItems]);

  const hasChildrenSet = useMemo(() => {
    const set = new Set<string>();
    for (const item of localItems) {
      if (item.parentId != null) set.add(item.parentId);
    }
    return set;
  }, [localItems]);

  const needle = search.trim();
  const { items: found, closest } = useMemo(() => searchList(localItems, needle, (item) => named(item.label)), [localItems, needle]);

  /**
   * Rows shown. Browsing: the tree, minus collapsed branches. Searching: every item whose name matches, at the
   * top level and closed; opening one shows the tree under it (its branches closed until opened in turn).
   * Row keys are tree paths: an item may show twice (as a match and under another match).
   */
  const visibleRows = useMemo<PickerRow[]>(() => {
    const rows: PickerRow[] = [];
    const visit = (parentId: string | null, depth: number, parentKey: string, isOpen: (key: string, item: PickerItem) => boolean) => {
      for (const item of (childrenByParent.get(parentId) ?? [])) {
        const key = `${parentKey}/${item.id}`;
        const open = isOpen(key, item);
        rows.push({ item, depth, key, open });
        if (open) visit(item.id, depth + 1, key, isOpen);
      }
    };
    if (!needle) {
      visit(null, 0, '', (_key, item) => !collapsedIds.has(item.id));
      return rows;
    }
    const isOpenInSearch = (key: string) => openSearchRows.has(key);
    for (const item of found) {
      const key = `match/${item.id}`;
      const open = isOpenInSearch(key);
      rows.push({ item, depth: 0, key, open, isMatch: true });
      if (open) visit(item.id, 1, key, isOpenInSearch);
    }
    return rows;
  }, [needle, found, childrenByParent, collapsedIds, openSearchRows]);

  function toggle(id: string) {
    if (localItems.find((item) => item.id === id)?.disabled) return;
    if (single) {
      onConfirm([id], pendingNew);
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleOpen(row: PickerRow) {
    const flip = (prev: Set<string>, key: string) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    };
    if (needle) setOpenSearchRows((prev) => flip(prev, row.key));
    else setCollapsedIds((prev) => flip(prev, row.item.id));
  }

  /** A new item is picked at once. */
  function pickNew(item: PickerItem) {
    if (single) {
      onConfirm([item.id], [...pendingNew, item]);
      return;
    }
    setLocalItems((prev) => [...prev, item]);
    setPendingNew((prev) => [...prev, item]);
    setSelected((prev) => new Set([...prev, item.id]));
    setSearch('');
  }

  async function createSearched() {
    const name = search.trim();
    if (!name || !createFromSearch || !newItemClass) return;
    if ((await newItemRequirements.lookUp()).length === 0) pickNew(createFromSearch.createItem(name, newItemClass.id));
  }

  function addNew() {
    const trimmed = newLabel.trim();
    if (!trimmed || !createItem) return;
    pickNew(createItem(trimmed, colorChoices.length > 0 ? newColor : undefined));
    setNewLabel('');
    setNewColor(colorChoices[0] ?? '#6366f1');
  }

  // Its own layer on top: inside a dialog, the dialog's styling would move it and cut it off.
  return createPortal(
    <div className="item-picker-overlay">
      <div className={`item-picker${single && viewport.height < CRAMPED_HEIGHT ? ' item-picker-cramped' : ''}`} style={placePanel(anchor, viewport, panelHeight)} ref={panelRef} role="dialog" aria-label={title}>
        <div className="item-picker-header">
          <span>{title}</span>
          <button type="button" className="item-picker-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        {subject && <div className="item-picker-subject">{subject}</div>}

        <SearchFilterPopup
          query={search}
          onQueryChange={setSearch}
          placeholder="Search…"
          label={`Search ${title.replace(/…$/, '')}`}
          items={visibleRows}
          closest={closest}
          itemKey={(row) => row.key}
          ItemComponent={PickerResult}
          context={{ selected, hasChildren: hasChildrenSet, single, needle, closest, toggleOpen, toggle }}
          onSelect={(row) => {
            const pickableRow = row.item.disabled ? visibleRows.find((candidate) => !candidate.item.disabled) : row;
            if (pickableRow) toggle(pickableRow.item.id);
          }}
          selectable={false}
          activateOnClick={false}
          autoFocus
          onEscape={onClose}
          searchClassName="item-picker-search-wrap"
          afterSearch={options && <div className="item-picker-options">{options}</div>}
          listClassName="item-picker-list"
          onSubmitEmpty={() => void createSearched()}
          emptyContent={<div className="item-picker-empty">{loading ? <LoadingLabel /> : emptyText(search, allowCreate)}</div>}
        />

        {createFromSearch && newItemClass && (
          <CreateFromSearch
            name={search}
            classChoices={createFromSearch.classChoices}
            chosen={newItemClass}
            onChoose={setNewItemClassId}
            onCreate={() => void createSearched()}
            required={newItemRequirements.known}
          />
        )}

        {allowCreate && createItem && (
          <div className="item-picker-add">
            <input
              type="text"
              className="item-picker-new-input"
              placeholder={`New ${title.toLowerCase().replace(/^pick\s*/i, '')} name…`}
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addNew(); } }}
            />
            {colorChoices.length > 0 && (
              <div className="item-picker-colors">
                {colorChoices.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`row-class-color-swatch${newColor === color ? ' selected' : ''}`}
                    style={{ background: color }}
                    onClick={() => setNewColor(color)}
                    aria-label={color}
                  />
                ))}
              </div>
            )}
            <button
              type="button"
              className="item-picker-add-btn"
              onClick={addNew}
              disabled={!newLabel.trim()}
            >
              + Add
            </button>
          </div>
        )}

        <div className="item-picker-footer">
          <button type="button" className="row-class-editor-cancel" onClick={onClose}>Cancel</button>
          {single && !required && (
            <button type="button" className="row-class-editor-cancel" onClick={() => onConfirm([], pendingNew)}>
              Clear
            </button>
          )}
          {!single && (
            <button
              type="button"
              className="row-class-editor-confirm"
              onClick={() => onConfirm(Array.from(selected), pendingNew)}
            >
              Apply
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function emptyText(search: string, allowCreate: boolean): string {
  if (search) return 'No matches.';
  return allowCreate ? 'No items yet. Add one below.' : 'Nothing to choose from.';
}
