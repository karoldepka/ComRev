'use client';

import { useState } from 'react';
import { Search } from 'lucide-react';
import { localStore } from '../../services/localStore';
import { CommandDialog } from '../ui/command';
import type { AllRowSearchState } from '../../hooks/useAllRowSearch';
import SearchFilterPopup, { type SearchFilterItemProps } from '../SearchFilterPopup';
import MatchText from './MatchText';
import ClassBadgeIcon from './ClassBadgeIcon';
import type { ClassBadge } from './classBadges';
import { SEARCH_SCOPES, type GlobalSearchResult, type SearchScope } from './search';

type ResultGroup = { kind: GlobalSearchResult['kind']; heading: string };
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

type ResultItemContext = { badgesFor: (classIds: string[]) => ClassBadge[] };

function ResultItem({ item, query, context }: SearchFilterItemProps<GlobalSearchResult, ResultItemContext>) {
  const needle = query.trim().toLowerCase();
  return (
    <>
      <span className="search-result-title">
        {'classIds' in item && context.badgesFor(item.classIds).slice(0, 2).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)}
        <span className="item-link-title"><MatchText text={item.title} needle={needle} /></span>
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
  results: GlobalSearchResult[];
  allRowSearch: AllRowSearchState;
  /** Query typed but not yet debounced into `results`; avoids flashing "No matches". */
  isSettling: boolean;
  onActivate: (result: GlobalSearchResult) => void;
  /** Class icons of a row with these classes (shown before its name, as on every link to an item). */
  badgesFor: (classIds: string[]) => ClassBadge[];
  onClose: () => void;
  /** Focus where the user was (e.g. the table) once it has closed, instead of the button that opened it. */
  restoreFocus: () => void;
  /** Opened by typing in the table: the caret goes after the typed text (else it is selected, to be typed over). */
  continueTyping?: boolean;
};

export default function GlobalSearchDialog({
  query, onQueryChange, scope, onScopeChange, results, allRowSearch, isSettling,
  onActivate, badgesFor, onClose, restoreFocus, continueTyping = false,
}: Props) {
  const hasTerm = query.trim().length > 0;
  const placeholder = SEARCH_SCOPES.find((option) => option.scope === scope)?.placeholder ?? 'Search columns and rows';
  const [rowsFirst, setRowsFirst] = useState(localStore.getSearchRowsFirst);
  const resultGroups = rowsFirst ? [...ROW_GROUPS, COLUMN_GROUP] : [COLUMN_GROUP, ...ROW_GROUPS];
  const orderedResults = resultGroups.flatMap(({ kind }) => results.filter((result) => result.kind === kind));
  const groupHeading = (result: GlobalSearchResult) => resultGroups.find(({ kind }) => kind === result.kind)?.heading ?? null;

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
        items={orderedResults}
        itemKey={(result) => result.id}
        groupLabel={groupHeading}
        ItemComponent={ResultItem}
        context={{ badgesFor }}
        onSelect={onActivate}
        onEscape={onClose}
        icon={<Search size={16} aria-hidden="true" />}
        resetKey={`${query}:${scope}:${rowsFirst}`}
        specialControls={
          <span className="ml-2 mr-3 hidden rounded-app border border-app-border bg-app-soft px-2 py-1 text-xs font-semibold tracking-normal text-app-subtle sm:inline-block">
            Ctrl Alt F
          </span>
        }
        topHeaderSettings={
          <div className="search-scope" role="radiogroup" aria-label="Search in">
            {SEARCH_SCOPES.map((option) => (
              <button
                key={option.scope}
                type="button"
                role="radio"
                aria-checked={scope === option.scope}
                className="search-scope-option"
                onClick={() => onScopeChange(option.scope)}
              >
                {option.label}
              </button>
            ))}
            {scope === 'all' && (
              <span className="search-order" role="radiogroup" aria-label="Show first">
                {SEARCH_ORDERS.map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    role="radio"
                    aria-checked={rowsFirst === option.rowsFirst}
                    className="search-scope-option"
                    onClick={() => { setRowsFirst(option.rowsFirst); localStore.setSearchRowsFirst(option.rowsFirst); }}
                  >
                    {option.label}
                  </button>
                ))}
              </span>
            )}
          </div>
        }
        emptyContent={hasTerm && !isSettling && !allRowSearch.loading && !allRowSearch.error
          ? <div className="px-3 py-4 text-sm text-app-muted">No matches</div>
          : null}
        footer={
          <>
            {hasTerm && allRowSearch.loading && (
              <div className="px-3 py-4 text-sm text-app-muted">Searching all rows...</div>
            )}
            {hasTerm && allRowSearch.error && (
              <div className="px-3 py-4 text-sm text-app-danger">All-row search failed: {allRowSearch.error}</div>
            )}
          </>
        }
        listAriaLabel="Search results"
        listClassName="max-h-[440px] overflow-y-auto overflow-x-hidden p-1.5"
      />
    </CommandDialog>
  );
}
