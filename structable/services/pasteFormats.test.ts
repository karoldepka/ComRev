import { describe, expect, it } from 'vitest';
import { countOutline, outlineClipboard, parseOutline } from './outlineText';
import { parseTsv, toTsv } from './tsv';
import { numberSeries, seriesValue } from '../components/tree-table/fill';
import { nowShortcut, nowText } from '../components/tree-table/insertNow';

describe('cells as spreadsheets copy them (tab-separated)', () => {
  it('reads a range copied from Google Sheets or Excel', () => {
    expect(parseTsv('a\tb\r\n1\t2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseTsv('only')).toEqual([['only']]);
    expect(parseTsv('a\t\tc')).toEqual([['a', '', 'c']]);
    expect(parseTsv('')).toEqual([]);
  });

  it('reads values holding tabs, line breaks and quotes', () => {
    expect(parseTsv('"two\nlines"\t"say ""hi"""\tplain')).toEqual([['two\nlines', 'say "hi"', 'plain']]);
  });

  it('writes what it reads back the same', () => {
    const rows = [['name', 'note'], ['A', 'with\ttab'], ['B', 'line\nbreak and "quotes"'], ['', '']];
    expect(parseTsv(toTsv(rows))).toEqual(rows);
  });
});

describe('a list pasted as an outline', () => {
  it('nests lines by indentation, with spaces or tabs', () => {
    const outline = parseOutline('Plan\n  Q1\n    January\n  Q2\nDone\n\tLater');
    expect(outline).toEqual([
      { name: 'Plan', children: [{ name: 'Q1', children: [{ name: 'January', children: [] }] }, { name: 'Q2', children: [] }] },
      { name: 'Done', children: [{ name: 'Later', children: [] }] },
    ]);
    expect(countOutline(outline)).toBe(6);
  });

  it('leaves list markers and checkboxes out of the names; a ticked box is done', () => {
    const outline = parseOutline('- one\n* two\n• three\n1. four\na) five\n- [x] ticked\n- [ ] open');
    expect(outline.map((item) => item.name)).toEqual(['one', 'two', 'three', 'four', 'five', 'ticked', 'open']);
    expect(outline.map((item) => Boolean(item.done))).toEqual([false, false, false, false, false, true, false]);
  });

  it('skips blank lines and keeps a dedent at the level it returns to', () => {
    expect(parseOutline('\nA\n    deep\n\n  middle\n')).toEqual([
      { name: 'A', children: [{ name: 'deep', children: [] }, { name: 'middle', children: [] }] },
    ]);
  });

  it('becomes copied nodes, pasted like nodes copied in the app', () => {
    const clipboard = outlineClipboard('Parent\n  Child\n- [x] Finished', 'table1')!;
    expect(clipboard.mode).toBe('copy');
    expect(clipboard.tableId).toBe('table1');
    const byId = new Map(clipboard.nodes.map((node) => [node.id, node]));
    const [parentId, finishedId] = clipboard.rootIds;
    expect(byId.get(parentId)?.full_name).toBe('Parent');
    expect((byId.get(parentId)?.parent_child as string[]).map((id) => byId.get(id)?.full_name)).toEqual(['Child']);
    expect(byId.get(finishedId)?.when_done).toEqual(expect.any(String));
    expect(outlineClipboard('\n  \n', 'table1')).toBeNull();
  });
});

describe('filling cells', () => {
  it('continues numbers in even steps as a series, as Sheets does', () => {
    expect(numberSeries([1, 2])).toEqual({ last: 2, step: 1 });
    expect(numberSeries([10, 20, 30])).toEqual({ last: 30, step: 10 });
    expect(numberSeries([5, 2.5])).toEqual({ last: 2.5, step: -2.5 });
    const tenths = numberSeries([0.1, 0.2, 0.3]);
    expect(tenths).toEqual({ last: 0.3, step: 0.1 });
    expect([1, 2, 3].map((ahead) => seriesValue(tenths!, ahead))).toEqual([0.4, 0.5, 0.6]);
  });

  it('repeats anything else', () => {
    expect(numberSeries([1])).toBeNull();
    expect(numberSeries([1, 1])).toBeNull();
    expect(numberSeries([1, 2, 4])).toBeNull();
    expect(numberSeries(['1', '2'])).toBeNull();
    expect(numberSeries([1, Number.NaN])).toBeNull();
  });
});

describe("today's date and the time, as Sheets' shortcuts", () => {
  const key = (code: string, modifiers: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
    ({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, code, ...modifiers });

  it('knows Ctrl+; Ctrl+Shift+; Ctrl+Alt+Shift+; (and Cmd on a Mac)', () => {
    expect(nowShortcut(key('Semicolon', { ctrlKey: true }))).toBe('date');
    expect(nowShortcut(key('Semicolon', { metaKey: true, shiftKey: true }))).toBe('time');
    expect(nowShortcut(key('Semicolon', { ctrlKey: true, altKey: true, shiftKey: true }))).toBe('dateTime');
    expect(nowShortcut(key('Semicolon', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(nowShortcut(key('Semicolon'))).toBeNull();
    expect(nowShortcut(key('KeyD', { ctrlKey: true }))).toBeNull();
  });

  it('writes the date and time of this device, or the words a date column understands', () => {
    const now = new Date(2026, 11, 3, 9, 5);
    expect(nowText('date', false, now)).toBe('2026-12-03');
    expect(nowText('time', false, now)).toBe('09:05');
    expect(nowText('dateTime', false, now)).toBe('2026-12-03 09:05');
    expect(nowText('date', true, now)).toBe('today');
    expect(nowText('time', true, now)).toBe('now');
  });
});
