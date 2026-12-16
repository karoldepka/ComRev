/**
 * Checks Export (services/exportOutline.ts) and outline paste (services/outlineText.ts) without a browser:
 * npx tsx scripts/check-export-outline.ts  (OPML reading needs DOMParser, so it is checked in the app).
 */
import assert from 'node:assert/strict';
import { exportOutline, exportFileName, outlineOrder, type ExportInput } from '../services/exportOutline';
import { parseOutline } from '../services/outlineText';
import type { DataRow } from '../types/table';

const startedAt = performance.now();
const rows: DataRow[] = [
  { id: 'a', full_name: 'Groceries', parent_child: ['b', 'c'], price: 3 },
  { id: 'b', full_name: 'Milk, 2 l', parent_child: [], price: 1.5, when_done: '2026-12-10T10:00:00Z' },
  { id: 'c', full_name: 'Bread "rye"', parent_child: ['d'], price: null },
  { id: 'd', full_name: 'Line one\nline | two', parent_child: [] },
  { id: 'e', full_name: 'Work <&>', parent_child: [] },
];
const input: ExportInput = {
  rows,
  rootId: null,
  columns: [{ id: 'price', label: 'Price' }],
  nameLabel: 'Full Name',
  nameOf: (row) => String(row['full_name'] ?? ''),
  cellText: (row, id) => (row[id] == null ? '' : String(row[id])),
  richText: (row, id) => { const value = row[id ?? 'full_name']; return typeof value === 'string' ? value : undefined; },
  notesOf: () => [],
  isDone: (row) => Boolean(row['when_done']),
};

assert.deepEqual(outlineOrder(rows, null).map((node) => `${node.depth}${node.row['id']}`), ['0a', '1b', '1c', '2d', '0e']);
assert.deepEqual(outlineOrder(rows, 'c').map((node) => `${node.depth}${node.row['id']}`), ['0d']);

const csv = exportOutline('csv', input, 'T').text;
assert.equal(csv.split('\r\n')[0], 'Level,Full Name,Price');
assert.equal(csv.split('\r\n')[2], '2,"Milk, 2 l",1.5');
assert.ok(csv.includes('2,"Bread ""rye""",'));

const table = exportOutline('markdown-table', input, 'T').text;
assert.ok(table.includes('| 3 | Line one<br>line \\| two |  |'), table);

const list = exportOutline('markdown-list', input, 'T').text;
assert.equal(list, '- Groceries\n  - [x] Milk, 2 l\n  - Bread "rye"\n    - Line one line | two\n- Work <&>');

const opml = exportOutline('opml', input, 'T').text;
assert.ok(opml.includes('<outline text="Groceries" _note="Price: 3">'), opml);
assert.ok(opml.includes('<outline text="Milk, 2 l" _note="Price: 1.5" _complete="true"/>'), opml);
assert.ok(opml.includes('<outline text="Work &lt;&amp;&gt;"/>'), opml);
assert.equal((opml.match(/<outline /g) ?? []).length, 5);
assert.equal((opml.match(/<\/outline>/g) ?? []).length, 2);

// Notes: a column in tables (only when there are any), a quote under the bullet, first in the node's OPML note.
const withNotes: ExportInput = { ...input, notesOf: (row) => (row['id'] === 'b' ? ['Semi-skimmed', 'See [shop](https://shop.example/)'] : []) };
assert.ok(!csv.includes('Notes'));
const notesCsv = exportOutline('csv', withNotes, 'T').text;
assert.equal(notesCsv.split('\r\n')[0], 'Level,Full Name,Price,Notes');
assert.ok(exportOutline('markdown-list', withNotes, 'T').text.includes('  - [x] Milk, 2 l\n    > Semi-skimmed\n    > See [shop](https://shop.example/)\n'));
assert.ok(exportOutline('opml', withNotes, 'T').text.includes('_note="Semi-skimmed&#10;See &lt;a href=&quot;https://shop.example/&quot;&gt;shop&lt;/a&gt;&#10;Price: 1.5"'));

// Plain text and the Markdown list read back as the same outline (ticked boxes as complete).
const text = exportOutline('text', input, 'T').text;
const names = (items: ReturnType<typeof parseOutline>): unknown => items.map((item) => [item.name, item.done ?? false, names(item.children)]);
const expected = [['Groceries', false, [['Milk, 2 l', false, []], ['Bread "rye"', false, [['Line one line | two', false, []]]]]], ['Work <&>', false, []]];
assert.deepEqual(names(parseOutline(text)), expected);
const fromList = names(parseOutline(list)) as unknown[];
assert.deepEqual((fromList[0] as unknown[])[2], [['Milk, 2 l', true, []], ['Bread "rye"', false, [['Line one line | two', false, []]]]]);

assert.equal(exportFileName('Mantras / Ideas: 2026', 'csv'), 'Mantras Ideas 2026.csv');
assert.equal(exportFileName('***', 'opml'), 'table.opml');

console.log(`export/outline checks passed in ${Math.round(performance.now() - startedAt)} ms`);
