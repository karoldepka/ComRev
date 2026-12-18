/** Checks filters, sort and paging answered from rows in memory, as the server would: npx tsx scripts/check-local-row-query.ts */
import assert from 'node:assert/strict';
import { filterRowsLocally, pageRowsLocally, type QueryColumn } from '../services/localRowQuery';
import type { DataRow } from '../types/table';

const columns: QueryColumn[] = [
  { id: 'person', types: ['reference'] },
  { id: 'tags', types: ['text', 'array'] },
  { id: 'money_amount', types: ['numeric'] },
  { id: 'note', types: ['text'] },
];
const rows = [
  { id: 'a', full_name: 'Kawa', person: 'iwanek', money_amount: 10, position: 'a0' },
  { id: 'b', full_name: 'Banany', person: ['wiktor'], money_amount: -142.78, note: 'oddaje blikiem', position: 'a1' },
  { id: 'c', full_name: 'Wafle', person: ['iwanek', 'damian'], money_amount: 60, tags: ['food'], position: 'a2' },
  { id: 'd', full_name: 'Jabłko', money_amount: 5, position: 'a3' },
] as unknown as DataRow[];
const ids = (found: DataRow[] | null) => found?.map((row) => row['id']);
const filter = (query: string) => ids(filterRowsLocally(rows, new URLSearchParams(query), columns));

assert.deepEqual(filter('sort=position:asc&page=1&per_page=50'), ['a', 'b', 'c', 'd'], 'no filters: every row');
assert.deepEqual(filter('person=iwanek'), ['a', 'c'], 'a reference holds one id or a list');
assert.deepEqual(filter('person=wiktor,damian'), ['b', 'c'], 'any of the chosen nodes');
assert.deepEqual(filter('money_amount_min=10'), ['a', 'c']);
assert.deepEqual(filter('money_amount_max=5'), ['b', 'd']);
assert.deepEqual(filter('q=BLIK'), ['b'], 'text search: name and text columns, any case');
assert.deepEqual(filter('q=waf&money_amount_min=0'), ['c'], 'every filter at once');
assert.deepEqual(filter('tags=food'), ['c'], 'a list column: one of its items');
assert.deepEqual(filter('note_like=BLIK'), ['b'], 'a column filter looks in that column only');
assert.deepEqual(filter('full_name_like=blik'), [], 'not in the other columns');
assert.deepEqual(filter('full_name_like=kawa,wafle'), ['a', 'c'], 'any of the comma-separated parts');
assert.equal(filterRowsLocally(rows, new URLSearchParams('when_created_after=2026-01-01T00:00:00Z'), columns), null, 'not checked here: the server answers');

const page = (query: string) => pageRowsLocally(rows, new URLSearchParams(query));
assert.deepEqual(page('per_page=2&page=2').data.map((row) => row['id']), ['c', 'd'], 'manual order, second page');
assert.equal(page('per_page=2').total, 4);
assert.deepEqual(page('sort=money_amount:desc:numeric').data.map((row) => row['id']), ['c', 'a', 'd', 'b']);

console.log('local row query: all checks passed');
