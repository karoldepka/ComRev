import { describe, expect, it } from 'vitest';
import { DEFAULT_SLIDESHOW_PREFS, currentIndex, nameOnlyToggled, showsNameOnly, shuffled, slideActionOf, slideOrder, slidesOf, steppedIndex, swipeAction } from './slideshowModel';
import type { TreeRow } from './columns';
import type { DataRow } from '../../types/table';

const key = (name: string, modifiers: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
  ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers });

describe('slideshow order', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  it('keeps the table order when not shuffled', () => {
    expect(slideOrder(ids, null)).toEqual(ids);
  });

  it('shuffles every node once, the same way for the same seed', () => {
    const order = slideOrder(ids, 42);
    expect([...order].sort()).toEqual(ids);
    expect(slideOrder(ids, 42)).toEqual(order);
    expect(shuffled(ids, 7)).not.toEqual(order);
  });
});

describe('moving through the slides', () => {
  it('goes round from the last slide to the first and back', () => {
    expect(steppedIndex(4, 1, 5)).toBe(0);
    expect(steppedIndex(0, -1, 5)).toBe(4);
    expect(steppedIndex(2, 1, 5)).toBe(3);
    expect(steppedIndex(0, 1, 0)).toBe(0);
  });

  it('follows the shown node when the order changes, and stays at its place when it is gone', () => {
    expect(currentIndex(['a', 'b', 'c'], 'c', 0)).toBe(2);
    expect(currentIndex(['a', 'c'], 'b', 1)).toBe(1);
    expect(currentIndex(['a'], 'b', 3)).toBe(0);
    expect(currentIndex([], null, 2)).toBe(0);
  });
});

describe('keys and swipes', () => {
  it('maps keys to actions; never with Ctrl, Alt or Cmd (the browser’s and the app’s)', () => {
    expect(slideActionOf(key('ArrowRight'))).toBe('next');
    expect(slideActionOf(key(' '))).toBe('next');
    expect(slideActionOf(key(' ', { shiftKey: true }))).toBe('previous');
    expect(slideActionOf(key('Enter'))).toBe('edit');
    expect(slideActionOf(key('F'))).toBe('fullScreen');
    expect(slideActionOf(key('Escape'))).toBe('close');
    expect(slideActionOf(key('ArrowRight', { ctrlKey: true }))).toBeUndefined();
    expect(slideActionOf(key('x'))).toBeUndefined();
  });

  it('reads a sideways swipe, not a scroll', () => {
    expect(swipeAction(-80, 10)).toBe('next');
    expect(swipeAction(80, 10)).toBe('previous');
    expect(swipeAction(30, 0)).toBeUndefined();
    expect(swipeAction(-80, 90)).toBeUndefined();
  });
});

describe('the slides of a view', () => {
  const row = (id: string, children: string[] = []): DataRow => ({ id, full_name: id, parent_child: children });
  const rows = [row('a', ['b', 'c']), row('b', ['d']), row('c'), row('d'), row('e')];
  const rowById = new Map(rows.map((each) => [String(each.id), each]));
  const treeRow = (id: string, pathKey: string, options: Partial<TreeRow> = {}): TreeRow => ({
    row: rowById.get(id) ?? {}, rowId: id, pathKey, depth: pathKey.split('/').length - 1, parentId: null,
    childIds: [], hasChildren: false, isExpanded: true, ...options,
  });
  const names = (slides: { rowId: string; ancestors: DataRow[] }[]) =>
    slides.map((slide) => [...slide.ancestors.map((each) => each.id), slide.rowId].join('>'));

  it('takes the nodes in order with where they are, those folded in a collapsed node too, each once', () => {
    const shown = [
      treeRow('a', 'a'),
      treeRow('b', 'a/b', { hasChildren: true, isExpanded: false }),
      treeRow('c', 'a/c'),
      treeRow('e', 'e'),
      treeRow('c', 'e/c'),
    ];
    expect(names(slidesOf(shown, rowById, () => [], null))).toEqual(['a', 'a>b', 'a>b>d', 'a>c', 'e']);
  });

  it('only the selected nodes when asked, with the ancestors the view does not show', () => {
    const shown = [treeRow('b', 'b'), treeRow('c', 'c')];
    const above = (id: string) => (id === 'b' ? [rowById.get('a') ?? {}] : []);
    expect(names(slidesOf(shown, rowById, above, new Set(['b'])))).toEqual(['a>b']);
  });
});

describe('what a slide shows', () => {
  it('"Name only" hides the path and the other cells, and brings both back', () => {
    expect(showsNameOnly(DEFAULT_SLIDESHOW_PREFS)).toBe(false);
    const nameOnly = { ...DEFAULT_SLIDESHOW_PREFS, ...nameOnlyToggled(DEFAULT_SLIDESHOW_PREFS) };
    expect(nameOnly).toMatchObject({ details: false, path: false });
    expect(showsNameOnly(nameOnly)).toBe(true);
    expect(nameOnlyToggled(nameOnly)).toEqual({ details: true, path: true });
  });

  it('takes N (name only) and B (the breadcrumb path) as keys', () => {
    expect(slideActionOf(key('n'))).toBe('nameOnly');
    expect(slideActionOf(key('B', { shiftKey: true }))).toBe('path');
    expect(slideActionOf(key('h'))).toBe('focus');
  });
});
