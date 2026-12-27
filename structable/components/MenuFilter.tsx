'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ITEM_SELECTOR } from '../hooks/useMenuKeyboard';
import { searchList } from '../utils/listSearch';
import ClosestNote from './ClosestNote';
import SearchField from './SearchField';
import { actionNamed } from './actionKeywords';

/** An action's name: its text without the shortcut hint ("Move into…", not "Move into…Ctrl+Shift+M"). */
function actionName(button: HTMLElement): string {
  return Array.from(button.childNodes)
    .filter((node) => !(node instanceof HTMLElement && node.classList.contains('menu-shortcut')))
    .map((node) => node.textContent ?? '')
    .join('');
}

/** Menu parts that belong to the search itself, not to the actions. */
const isSearchPart = (element: HTMLElement) =>
  element.classList.contains('menu-search') || element.classList.contains('menu-search-empty') || element.classList.contains('menu-more');

const isDivider = (element: HTMLElement) => element.classList.contains('menu-divider');
const isLabel = (element: HTMLElement) => element.classList.contains('menu-section-label');
const isAction = (element: HTMLElement) => element.tagName === 'BUTTON' || element.tagName === 'A';
/**
 * A field or note the search finds like an action (the filter box, "Calculated: no sort or filter by value yet"): it names
 * itself with `data-search-name` (and may add `data-keywords`).
 */
const SEARCHABLE_PART = '[data-search-name]';
const isSearchable = (element: HTMLElement) => isAction(element) || element.matches(SEARCHABLE_PART);
const searchNameOf = (element: HTMLElement) => element.dataset.searchName ?? actionName(element);

/**
 * A divider or section label whose part of the menu has nothing shown (its actions all behind "More…") steps
 * aside too: a divider's part runs to the next divider, a label's to the next label or divider.
 */
function hideEmptySections(elements: HTMLElement[]): void {
  elements.forEach((element, index) => {
    // A label that says something itself ("Calculated: no sort or filter by value yet") stays.
    if ((!isDivider(element) && !isLabel(element)) || isSearchable(element)) return;
    const next = elements.slice(index + 1);
    const ends = isDivider(element) ? isDivider : (candidate: HTMLElement) => isDivider(candidate) || isLabel(candidate);
    const end = next.findIndex(ends);
    const part = end < 0 ? next : next.slice(0, end);
    element.hidden = !part.some((candidate) => !isDivider(candidate) && (!isLabel(candidate) || isSearchable(candidate)) && !candidate.hidden);
  });
}

type Matching = {
  matches: number;
  /** Rare actions behind "More…". */
  rare: number;
  /** Nothing matches as typed: the actions shown are the closest ones. */
  closest: boolean;
};

/**
 * Shows only the menu's actions matching `query` (section labels and dividers step aside while filtering);
 * less used actions (`data-rare`) show only when searching or when the menu is expanded ("More…").
 * Returns how many match and how many rare actions wait behind "More…". Works on the rendered buttons and links,
 * so any menu built from them can use it.
 */
function useMatchingActions(menuRef: RefObject<HTMLElement | null>, query: string, expanded: boolean): Matching {
  const [result, setResult] = useState<Matching>({ matches: -1, rare: 0, closest: false });
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const filtering = query.trim().length > 0;
    let matches = 0;
    let rare = 0;
    const elements = (Array.from(menu.children) as HTMLElement[]).filter((element) => !isSearchPart(element));
    const { items, closest } = searchList(elements.filter(isSearchable), query, (element) => actionNamed(searchNameOf(element), element.dataset.keywords));
    const found = new Set(items);
    for (const element of elements) {
      if (isSearchable(element)) {
        const tucked = element.dataset.rare === 'true' && !filtering && !expanded;
        const match = !tucked && found.has(element);
        element.hidden = !match;
        if (match) matches++;
        if (tucked) rare++;
      } else {
        element.hidden = filtering;
      }
    }
    if (!filtering) hideEmptySections(elements);
    setResult((previous) => (previous.matches === matches && previous.rare === rare && previous.closest === closest ? previous : { matches, rare, closest }));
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
  const { matches, rare, closest } = useMatchingActions(menuRef, enabled ? query : '', expanded || !enabled);
  if (!enabled) return { search: null, footer: null };
  const firstMatch = () => menuRef.current?.querySelector<HTMLElement>(
    [...ITEM_SELECTOR.split(', '), `${SEARCHABLE_PART}:not([hidden])`].map((item) => `:scope > ${item}`).join(', '),
  );
  // A found field takes the focus (its box, or its button); an action runs.
  const enterMatch = (match: HTMLElement | null | undefined, run: boolean) => {
    if (!match) return;
    if (isAction(match)) { if (run) match.click(); else match.focus({ preventScroll: true }); return; }
    match.querySelector<HTMLElement>('input, textarea, select, button:not(:disabled)')?.focus({ preventScroll: true });
  };
  return {
    search: (
      <div className="menu-search" onClick={(e) => e.stopPropagation()}>
        <SearchField
          inputRef={searchRef}
          placeholder="Search actions…"
          label="Search actions"
          value={query}
          onChange={setQuery}
          onSubmit={() => enterMatch(firstMatch(), true)}
          onArrowDown={() => enterMatch(firstMatch(), false)}
          onEscape={onClose}
          escapeClearsFirst={false}
        />
        <ClosestNote query={query} closest={closest} />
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
              // The button goes away: focus stays in the menu, on the first action (or field) it brought.
              window.setTimeout(() => enterMatch(menuRef.current?.querySelector<HTMLElement>('[data-rare="true"]:not([hidden])'), false), 0);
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
