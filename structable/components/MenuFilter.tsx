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

/** Menu parts that belong to the search itself, not to the actions. */
const isSearchPart = (element: HTMLElement) =>
  element.classList.contains('menu-search') || element.classList.contains('menu-search-empty') || element.classList.contains('menu-more');

const isDivider = (element: HTMLElement) => element.classList.contains('menu-divider');
const isLabel = (element: HTMLElement) => element.classList.contains('menu-section-label');

/**
 * A divider or section label whose part of the menu has nothing shown (its actions all behind "More…") steps
 * aside too: a divider's part runs to the next divider, a label's to the next label or divider.
 */
function hideEmptySections(elements: HTMLElement[]): void {
  elements.forEach((element, index) => {
    if (!isDivider(element) && !isLabel(element)) return;
    const next = elements.slice(index + 1);
    const ends = isDivider(element) ? isDivider : (candidate: HTMLElement) => isDivider(candidate) || isLabel(candidate);
    const end = next.findIndex(ends);
    const part = end < 0 ? next : next.slice(0, end);
    element.hidden = !part.some((candidate) => !isDivider(candidate) && !isLabel(candidate) && !candidate.hidden);
  });
}

/**
 * Shows only the menu's actions matching `query` (section labels and dividers step aside while filtering);
 * less used actions (`data-rare`) show only when searching or when the menu is expanded ("More…").
 * Returns how many match and how many rare actions wait behind "More…". Works on the rendered buttons and links,
 * so any menu built from them can use it.
 */
function useMatchingActions(menuRef: RefObject<HTMLElement | null>, query: string, expanded: boolean): { matches: number; rare: number } {
  const [result, setResult] = useState({ matches: -1, rare: 0 });
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const filtering = query.trim().length > 0;
    let matches = 0;
    let rare = 0;
    const elements = (Array.from(menu.children) as HTMLElement[]).filter((element) => !isSearchPart(element));
    for (const element of elements) {
      if (element.tagName === 'BUTTON' || element.tagName === 'A') {
        const tucked = element.dataset.rare === 'true' && !filtering && !expanded;
        const match = !tucked && (!filtering || actionMatches(actionName(element), query, element.dataset.keywords));
        element.hidden = !match;
        if (match) matches++;
        if (tucked) rare++;
      } else {
        element.hidden = filtering;
      }
    }
    if (!filtering) hideEmptySections(elements);
    setResult((previous) => (previous.matches === matches && previous.rare === rare ? previous : { matches, rare }));
  });
  return result;
}

/**
 * A searchable action menu: the search box on top (Enter runs the first match, ↓ moves into the list), typing on
 * an action filters (focus moves to the box), and a line when nothing matches. Less used actions (`data-rare`)
 * wait behind "More…" at the bottom, and searching always finds them. Touch screens don't focus the box
 * on open, so the on-screen keyboard only comes up when tapped (the menu then fits above it).
 */
export function useMenuFilter(menuRef: RefObject<HTMLElement | null>, { enabled = true, resetKey, onClose }: {
  enabled?: boolean;
  /** Changes when the menu shows other actions (another node, a submenu): the search starts empty. */
  resetKey?: unknown;
  onClose?: () => void;
}): { search: ReactNode; footer: ReactNode; onTypeToFilter?: (character: string) => void } {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setQuery(''); setExpanded(false); }, [resetKey]);
  const { matches, rare } = useMatchingActions(menuRef, enabled ? query : '', expanded || !enabled);
  if (!enabled) return { search: null, footer: null };
  const firstMatch = () => menuRef.current?.querySelector<HTMLElement>(ITEM_SELECTOR.split(', ').map((item) => `:scope > ${item}`).join(', '));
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
          escapeClearsFirst={false}
        />
      </div>
    ),
    footer: (
      <>
        {matches === 0 && query.trim() && <div className="menu-search-empty">No action matches “{query.trim()}”.</div>}
        {rare > 0 && !query.trim() && (
          <button
            type="button"
            className="menu-more"
            title="Less used actions (searching finds them too)"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(true);
              // The button goes away: focus stays in the menu, on the first action it brought.
              window.setTimeout(() => menuRef.current?.querySelector<HTMLElement>('[data-rare="true"]:not([hidden])')?.focus({ preventScroll: true }), 0);
            }}
          >
            More… ({rare})
          </button>
        )}
      </>
    ),
    onTypeToFilter: (character) => {
      setQuery((previous) => previous + character);
      searchRef.current?.focus({ preventScroll: true });
    },
  };
}
