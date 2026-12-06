'use client';

import React, { useEffect, useState } from 'react';
import { localStore } from '../../services/localStore';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '../ui/command';
import type { AllRowSearchState } from '../../hooks/useAllRowSearch';
import { SEARCH_SCOPES, type GlobalSearchResult, type SearchScope } from './search';
import MatchText from './MatchText';
import ClassBadgeIcon from './ClassBadgeIcon';
import type { ClassBadge } from './classBadges';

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

export default function GlobalSearchDialog({ query, onQueryChange, scope, onScopeChange, results, allRowSearch, isSettling, onActivate, badgesFor, onClose, restoreFocus, continueTyping = false }: Props) {
  const hasTerm = query.trim().length > 0;
  const needle = query.trim().toLowerCase();
  const placeholder = SEARCH_SCOPES.find((option) => option.scope === scope)?.placeholder;
  const [rowsFirst, setRowsFirst] = useState(localStore.getSearchRowsFirst);
  const resultGroups = rowsFirst ? [...ROW_GROUPS, COLUMN_GROUP] : [COLUMN_GROUP, ...ROW_GROUPS];
  // Enter takes the first result: it is highlighted whenever the results change (arrows move from there).
  const firstResultId = hasTerm
    ? resultGroups.map(({ kind }) => results.find((result) => result.kind === kind)).find(Boolean)?.id ?? ''
    : '';
  const [highlighted, setHighlighted] = useState(firstResultId);
  useEffect(() => setHighlighted(firstResultId), [firstResultId, results]);

  /**
   * Focus the search box as the dialog opens, before the next key arrives: opened by typing, the caret goes
   * after the typed letter (selecting it, as the dialog would, lets the next letter replace it); else its
   * text is selected, to be typed over.
   */
  const focusSearchBox = (event: Event) => {
    const input = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('[cmdk-input]');
    if (!input) return;
    event.preventDefault();
    input.focus();
    if (continueTyping) input.setSelectionRange(input.value.length, input.value.length);
    else input.select();
  };

  return (
    <CommandDialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
      onOpenAutoFocus={focusSearchBox}
    >
      <Command shouldFilter={false} value={highlighted} onValueChange={setHighlighted}>
        <div className="flex items-center border-b border-app-border">
          <CommandInput value={query} onValueChange={onQueryChange} placeholder={placeholder} />
          <CommandShortcut className="mr-3 hidden rounded-app border border-app-border bg-app-soft px-2 py-1 font-semibold tracking-normal sm:inline-block">
            Ctrl Alt F
          </CommandShortcut>
        </div>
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
        <CommandList>
          {hasTerm && resultGroups.map(({ kind, heading }) => {
            const groupResults = results.filter((result) => result.kind === kind);
            if (groupResults.length === 0) return null;
            return (
              <CommandGroup key={kind} heading={heading}>
                {groupResults.map((result) => (
                  <CommandItem key={result.id} value={result.id} onSelect={() => onActivate(result)}>
                    <span className="search-result-title">
                      {'classIds' in result && badgesFor(result.classIds).slice(0, 2).map((badge) => <ClassBadgeIcon key={badge.id} badge={badge} />)}
                      <span className="item-link-title"><MatchText text={result.title} needle={needle} /></span>
                    </span>
                    <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-app-muted"><MatchText text={result.detail} needle={needle} /></span>
                  </CommandItem>
                ))}
              </CommandGroup>
            );
          })}
          {hasTerm && results.length === 0 && !isSettling && !allRowSearch.loading && !allRowSearch.error && (
            <CommandEmpty>No matches</CommandEmpty>
          )}
          {hasTerm && allRowSearch.loading && (
            <div className="px-3 py-4 text-sm text-app-muted">Searching all rows...</div>
          )}
          {hasTerm && allRowSearch.error && (
            <div className="px-3 py-4 text-sm text-app-danger">All-row search failed: {allRowSearch.error}</div>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
