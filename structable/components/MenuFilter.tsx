'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ITEM_SELECTOR } from '../hooks/useMenuKeyboard';
import SearchField from './SearchField';
import { actionSearchWords, wordsOf } from './actionKeywords';

/** An action's name: its text without the shortcut hint ("Move into…", not "Move into…Ctrl+Shift+M"). */
function actionName(button: HTMLElement): string {
  return Array.from(button.childNodes)
    .filter((node) => !(node instanceof HTMLElement && node.classList.contains('menu-shortcut')))
    .map((node) => node.textContent ?? '')
    .join('');
}

/**
 * Every typed word starts a word of the name or of its keywords: "co" finds Copy and Add comment, "mo in" finds
 * Move into, "add sub-item" finds Add child (see actionKeywords.ts).
 */
export function actionMatches(name: string, query: string, extraKeywords = ''): boolean {
  const terms = wordsOf(query);
  const words = actionSearchWords(name, extraKeywords);
  return terms.every((term) => words.some((word) => word.startsWith(term)));
}

/**
 * Shows only the menu's actions matching `query` (section labels and dividers step aside while filtering);
 * returns how many match. Works on the rendered buttons, so any menu built from buttons can use it.
 */
function useMatchingActions(menuRef: RefObject<HTMLElement | null>, query: string): number {
  const [matches, setMatches] = useState(-1);
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const filtering = query.trim().length > 0;
    let count = 0;
    for (const element of Array.from(menu.children) as HTMLElement[]) {
      if (element.classList.contains('menu-search') || element.classList.contains('menu-search-empty')) continue;
      if (element.tagName === 'BUTTON') {
        const match = !filtering || actionMatches(actionName(element), query, element.dataset.keywords);
        element.hidden = !match;
        if (match) count++;
      } else {
        element.hidden = filtering;
      }
    }
    setMatches(count);
  });
  return matches;
}

/**
 * A searchable action menu: the search box on top (Enter runs the first match, ↓ moves into the list), typing on
 * an action filters (focus moves to the box), and a line when nothing matches. Touch screens don't focus the box
 * on open, so the on-screen keyboard only comes up when tapped (the menu then fits above it).
 */
export function useMenuFilter(menuRef: RefObject<HTMLElement | null>, { enabled = true, resetKey, onClose }: {
  enabled?: boolean;
  /** Changes when the menu shows other actions (another node, a submenu): the search starts empty. */
  resetKey?: unknown;
  onClose?: () => void;
}): { search: ReactNode; noMatch: ReactNode; onTypeToFilter?: (character: string) => void } {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setQuery(''); }, [resetKey]);
  const matches = useMatchingActions(menuRef, enabled ? query : '');
  if (!enabled) return { search: null, noMatch: null };
  const firstMatch = () => menuRef.current?.querySelector<HTMLButtonElement>(`:scope > ${ITEM_SELECTOR}`);
  return {
    search: (
      <div className="menu-search" onClick={(e) => e.stopPropagation()}>
        <SearchField
          inputRef={searchRef}
          placeholder="Search actions…"
          label="Search actions"
          value={query}
          onChange={setQuery}
          onSubmit={() => firstMatch()?.click()}
          onArrowDown={() => firstMatch()?.focus({ preventScroll: true })}
          onEscape={onClose}
        />
      </div>
    ),
    noMatch: matches === 0 ? <div className="menu-search-empty">No action matches “{query.trim()}”.</div> : null,
    onTypeToFilter: (character) => {
      setQuery((previous) => previous + character);
      searchRef.current?.focus({ preventScroll: true });
    },
  };
}
