'use client';

import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { localStore } from '../../services/localStore';
import { CommandDialog } from '../ui/command';
import type { AllRowSearchState } from '../../hooks/useAllRowSearch';
import type { RecentSearch } from '../../hooks/useRecentSearch';
import SearchFilterPopup, { type SearchFilterItemProps } from '../SearchFilterPopup';
import MatchText from './MatchText';
import NodeLabel from '../NodeLabel';
import SegmentedControl from '../ui/SegmentedControl';
import type { ClassBadge } from './classBadges';
import { SEARCH_SCOPES, type GlobalSearchResult, type SearchScope } from './search';
import { LoadingLabel } from '../Spinner';

type ResultGroup = { kind: GlobalSearchResult['kind']; heading: string };
const RECENT_GROUP: ResultGroup = { kind: 'recent-row', heading: 'Recently used' };
const COLUMN_GROUP: ResultGroup = { kind: 'column', heading: 'Columns' };
const ROW_GROUPS: ResultGroup[] = [
  { kind: 'displayed-row', heading: 'Displayed Rows' },
  { kind: 'all-row', heading: 'All Rows' },
];
/** Which matches come first (and get Enter): remembered on this device. */
const SEARCH_ORDERS = [
  { rowsFirst: true, label: 'Rows first' },
  { rowsFirst: false, label: 'Columns first' },
];

type ResultItemContext = { badgesFor: (classIds: string[]) => ClassBadge[]; closest: boolean };

/** "+ New node “…”" / "+ New column “…”": made from the search term, after the matches. */
type CreateItem = { id: string; kind: 'create'; what: 'node' | 'column'; title: string };
type SearchItem = GlobalSearchResult | CreateItem;
const CREATE_GROUP_HEADING = 'Create';

function ResultItem({ item, query, context }: SearchFilterItemProps<SearchItem, ResultItemContext>) {
  const needle = query.trim();
  if (item.kind === 'create') {
    return (
      <>
        <span className="search-result-title">
          <Plus size={14} aria-hidden />
          <span className="item-link-title">New {item.what} “{item.title}”</span>
        </span>
        <span className="text-xs text-app-muted">{item.what === 'node' ? 'Add a node of this name (with its class and attributes)' : 'Add a column (or class attribute) of this name'}</span>
      </>
    );
  }
  return (
    <>
      <span className="search-result-title">
        <NodeLabel title={item.title} badges={'classIds' in item ? context.badgesFor(item.classIds) : []} needle={needle} closest={context.closest} />
      </span>
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-app-muted"><MatchText text={item.detail} needle={needle} /></span>
    </>
  );
}

type Props = {
  query: string;
  onQueryChange: (query: string) => void;
  scope: SearchScope;
  onScopeChange: (scope: SearchScope) => void;
  /** The matches; with nothing typed, the recently used nodes. */
  results: GlobalSearchResult[];
  /** Nothing fits as typed: `results` are the closest names. */
  closest: boolean;
  /** Looking for the closest names (nothing fits as typed). */
  closestLoading: boolean;
  recent: Pick<RecentSearch, 'loading' | 'error'>;
  allRowSearch: AllRowSearchState;
  /** Query typed but not yet debounced into `results`; avoids flashing "No matches". */
  isSettling: boolean;
  onActivate: (result: GlobalSearchResult) => void;
  /** Adds a node named so (offered after the matches; unset: not offered). */
  onCreateNode?: (name: string) => void;
  /** Opens Add column with this name (offered after the matches; unset: not offered). */
  onCreateColumn?: (name: string) => void;
  /** Class icons of a row with these classes (shown before its name, as on every link to an item). */
  badgesFor: (classIds: string[]) => ClassBadge[];
  onClose: () => void;
  /** Focus where the user was (e.g. the table) once it has closed, instead of the button that opened it. */
  restoreFocus: () => void;
  /** Opened by typing in the table: the caret goes after the typed text (else it is selected, to be typed over). */
  continueTyping?: boolean;
};

export default function GlobalSearchDialog({
  query, onQueryChange, scope, onScopeChange, results, closest, closestLoading, recent, allRowSearch, isSettling,
  onActivate, onCreateNode, onCreateColumn, badgesFor, onClose, restoreFocus, continueTyping = false,
}: Props) {
  const hasTerm = query.trim().length > 0;
  const placeholder = SEARCH_SCOPES.find((option) => option.scope === scope)?.placeholder ?? 'Search columns and rows';
  const [rowsFirst, setRowsFirst] = useState(localStore.getSearchRowsFirst);
  const matchGroups = rowsFirst ? [...ROW_GROUPS, COLUMN_GROUP] : [COLUMN_GROUP, ...ROW_GROUPS];
  // By what is in the box now, not by `results` (they follow a moment later): Enter never opens a recent node for a typed text.
  const resultGroups = hasTerm ? matchGroups : [RECENT_GROUP];
  const orderedResults = resultGroups.flatMap(({ kind }) => results.filter((result) => result.kind === kind));
  const term = query.trim();
  // Nothing matching is no dead end: make it (Enter takes it when there are no matches).
  const createItems: CreateItem[] = term && !isSettling ? [
    ...(onCreateNode && scope !== 'columns' ? [{ id: 'create:node', kind: 'create' as const, what: 'node' as const, title: term }] : []),
    ...(onCreateColumn && scope !== 'row-names' ? [{ id: 'create:column', kind: 'create' as const, what: 'column' as const, title: term }] : []),
  ] : [];
  const items: SearchItem[] = [...orderedResults, ...createItems];
  const groupHeading = (result: SearchItem) => (result.kind === 'create'
    ? CREATE_GROUP_HEADING
    : resultGroups.find(({ kind }) => kind === result.kind)?.heading ?? null);
  const activate = (item: SearchItem) => {
    if (item.kind !== 'create') { onActivate(item); return; }
    if (item.what === 'node') onCreateNode?.(item.title);
    else onCreateColumn?.(item.title);
  };

  const focusSearchBox = (event: Event) => {
    const input = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('.search-filter-popup-search input');
    if (!input) return;
    event.preventDefault();
    input.focus();
    if (continueTyping) input.setSelectionRange(input.value.length, input.value.length);
    else input.select();
  };

  return (
    <CommandDialog
      open
      className="global-search-dialog"
      onOpenChange={(open) => { if (!open) onClose(); }}
      onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
      onOpenAutoFocus={focusSearchBox}
    >
      <SearchFilterPopup
        query={query}
        onQueryChange={onQueryChange}
        placeholder={placeholder}
        label="Search columns and rows"
        items={items}
        closest={closest && hasTerm}
        itemKey={(result) => result.id}
        groupLabel={groupHeading}
        ItemComponent={ResultItem}
        context={{ badgesFor, closest }}
        onSelect={activate}
        onEscape={onClose}
        icon={<Search size={16} aria-hidden="true" />}
        resetKey={`${query}:${scope}:${rowsFirst}`}
        specialControls={
          <span className="ml-2 mr-3 hidden rounded-app border border-app-border bg-app-soft px-2 py-1 text-xs font-semibold tracking-normal text-app-subtle sm:inline-block">
            Ctrl Alt F
          </span>
        }
        topHeaderSettings={
          <div className="search-scope">
            <SegmentedControl
              label="Search in"
              options={SEARCH_SCOPES.map((option) => ({ value: option.scope, label: option.label }))}
              value={scope}
              onChange={onScopeChange}
            />
            {scope === 'all' && (
              <SegmentedControl
                label="Show first"
                className="search-order"
                options={SEARCH_ORDERS.map((option) => ({ value: option.rowsFirst, label: option.label }))}
                value={rowsFirst}
                onChange={(first) => { setRowsFirst(first); localStore.setSearchRowsFirst(first); }}
              />
            )}
          </div>
        }
        emptyContent={hasTerm && !isSettling && !allRowSearch.loading && !closestLoading && !allRowSearch.error
          ? <div className="px-3 py-4 text-sm text-app-muted">No matches</div>
          : null}
        footer={
          <>
            {!hasTerm && items.length === 0 && recent.loading && (
              <div className="px-3 py-4 text-sm text-app-muted"><LoadingLabel label="Reading the recently used…" /></div>
            )}
            {!hasTerm && recent.error && (
              <div className="px-3 py-4 text-sm text-app-muted">Some recently used may be missing: {recent.error}</div>
            )}
            {hasTerm && allRowSearch.loading && (
              <div className="px-3 py-4 text-sm text-app-muted">
                <LoadingLabel label={scope === 'all-tables' ? 'Searching all tables and columns…' : 'Searching all rows…'} />
              </div>
            )}
            {hasTerm && closestLoading && (
              <div className="px-3 py-4 text-sm text-app-muted"><LoadingLabel label="Looking for similar names…" /></div>
            )}
            {hasTerm && allRowSearch.error && (
              <div className="px-3 py-4 text-sm text-app-danger">
                {scope === 'all-tables' ? 'Global search: ' : 'All-row search failed: '}{allRowSearch.error}
              </div>
            )}
          </>
        }
        listAriaLabel="Search results"
        listClassName="max-h-[440px] overflow-y-auto overflow-x-hidden p-1.5"
      />
    </CommandDialog>
  );
}
