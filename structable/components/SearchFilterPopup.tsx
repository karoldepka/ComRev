'use client';

import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode, type RefObject } from 'react';
import ClosestNote from './ClosestNote';
import SearchField from './SearchField';

export type SearchFilterItemProps<Item, Context = undefined> = {
  item: Item;
  query: string;
  context: Context;
};

type Props<Item, Context = undefined> = {
  query: string;
  onQueryChange: (query: string) => void;
  placeholder: string;
  label: string;
  items: readonly Item[];
  /** Nothing fits as typed: `items` are the closest ones (utils/listSearch.ts), which is said above them. */
  closest?: boolean;
  itemKey: (item: Item) => string;
  ItemComponent: ComponentType<SearchFilterItemProps<Item, Context>>;
  context: Context;
  onSelect?: (item: Item) => void;
  /** Enter when nothing matches. */
  onSubmitEmpty?: () => void;
  selectable?: boolean;
  activateOnClick?: boolean;
  groupLabel?: (item: Item) => string | null;
  header?: ReactNode;
  icon?: ReactNode;
  topHeaderSettings?: ReactNode;
  specialControls?: ReactNode;
  afterSearch?: ReactNode;
  emptyContent?: ReactNode;
  footer?: ReactNode;
  listAriaLabel?: string;
  className?: string;
  searchClassName?: string;
  listClassName?: string;
  optionClassName?: string;
  autoFocus?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  onEscape?: () => void;
  escapeClearsFirst?: boolean;
  resetKey?: unknown;
};

type Group<Item> = { label: string | null; items: Item[] };

function groupItems<Item>(items: readonly Item[], groupLabel?: (item: Item) => string | null): Group<Item>[] {
  const groups: Group<Item>[] = [];
  for (const item of items) {
    const label = groupLabel?.(item) ?? null;
    const previous = groups[groups.length - 1];
    if (previous?.label === label) previous.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

/** Search field and result list shared by the app's searchable pickers and filter panels. */
export default function SearchFilterPopup<Item, Context = undefined>({
  query,
  onQueryChange,
  placeholder,
  label,
  items,
  closest = false,
  itemKey,
  ItemComponent,
  context,
  onSelect,
  onSubmitEmpty,
  groupLabel,
  header,
  icon,
  topHeaderSettings,
  specialControls,
  afterSearch,
  emptyContent,
  footer,
  listAriaLabel = label,
  className,
  searchClassName,
  listClassName,
  optionClassName,
  autoFocus,
  inputRef,
  onEscape,
  escapeClearsFirst = false,
  resetKey = query,
  selectable = true,
  activateOnClick = true,
}: Props<Item, Context>) {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const keys = useMemo(() => items.map(itemKey), [items, itemKey]);
  const keySignature = keys.join('\u0000');
  const indexByKey = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys]);
  const [activeKey, setActiveKey] = useState('');
  const activeIndex = keys.indexOf(activeKey);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : items[0];
  const groups = useMemo(() => groupItems(items, groupLabel), [groupLabel, items]);

  useEffect(() => {
    setActiveKey('');
  }, [keySignature, resetKey]);

  useEffect(() => {
    const activeOption = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"], [data-active="true"]');
    activeOption?.scrollIntoView({ block: 'nearest' });
  }, [activeKey]);

  const moveActive = (direction: -1 | 1) => {
    if (keys.length === 0) return;
    const nextIndex = activeIndex < 0
      ? direction === 1 ? 0 : keys.length - 1
      : (activeIndex + direction + keys.length) % keys.length;
    setActiveKey(keys[nextIndex]);
  };

  return (
    <div className={`search-filter-popup${className ? ` ${className}` : ''}`}>
      {header}
      <div className={`search-filter-popup-search${searchClassName ? ` ${searchClassName}` : ''}`}>
        {icon && <span className="search-filter-popup-icon" aria-hidden="true">{icon}</span>}
        <SearchField
          value={query}
          onChange={onQueryChange}
          placeholder={placeholder}
          label={label}
          onSubmit={() => { if (activeItem) onSelect?.(activeItem); else onSubmitEmpty?.(); }}
          onArrowDown={() => moveActive(1)}
          onArrowUp={() => moveActive(-1)}
          onEscape={onEscape}
          escapeClearsFirst={escapeClearsFirst}
          inputRef={inputRef}
          autoFocus={autoFocus}
          role={selectable ? 'combobox' : 'searchbox'}
          ariaExpanded={selectable ? true : undefined}
          ariaControls={selectable ? listId : undefined}
          ariaActiveDescendant={selectable && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
        />
        {specialControls}
      </div>
      {topHeaderSettings}
      {afterSearch}
      <ClosestNote query={query} closest={closest} />
      <div
        ref={listRef}
        id={listId}
        className={`search-filter-popup-list${listClassName ? ` ${listClassName}` : ''}`}
        role={selectable ? 'listbox' : undefined}
        aria-label={selectable ? listAriaLabel : undefined}
      >
        {groups.map((group, groupIndex) => (
          <div key={`${group.label ?? 'ungrouped'}-${groupIndex}`} role={selectable && group.label ? 'group' : undefined} aria-label={selectable ? group.label ?? undefined : undefined}>
            {group.label && <div className="search-filter-popup-group">{group.label}</div>}
            {group.items.map((item) => {
              const key = itemKey(item);
              const index = indexByKey.get(key) ?? -1;
              const Item = ItemComponent;
              return (
                <div
                  key={key}
                  id={`${listId}-${index}`}
                  role={selectable ? 'option' : undefined}
                  aria-selected={selectable ? activeKey === key : undefined}
                  data-active={activeKey === key || undefined}
                  className={`search-filter-popup-option${optionClassName ? ` ${optionClassName}` : ''}`}
                  onMouseMove={() => setActiveKey(key)}
                  onClick={() => { if (activateOnClick) onSelect?.(item); }}
                >
                  <Item item={item} query={query} context={context} />
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {items.length === 0 && emptyContent}
      {footer}
    </div>
  );
}
