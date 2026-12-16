/** Checks services/cellConflict.ts: which values a cell in conflict offers. Run: npx tsx scripts/check-cell-conflicts.ts */
import assert from 'node:assert/strict';
import { companionFieldName, conflictOfCell, conflictsIn, timeOfEdit } from '../services/cellConflict';
import { describeEdit, type HistoryEntry } from '../services/history';
import type { DataRow } from '../types/table';

const row = (cells: Record<string, unknown>) => ({ id: 'book', ...cells }) as DataRow;
const phone = { value: 6, hlc: '1796640000001-00000-phone' };
const laptop = { value: 7, hlc: '1796640000002-00000-laptop' };
const options = (cells: Record<string, unknown>) => conflictOfCell(row(cells), 'price')?.options.map(({ value, shown }) => [value, shown]);

assert.deepEqual(options({ price: 7, price__conflict: [phone, laptop] }), [[7, true], [6, false]], 'the value in the cell comes first');
assert.deepEqual(options({ price: 9, price__conflict: [phone, laptop] }), [[9, true], [7, false], [6, false]], 'changed again since: that value is offered too');
assert.deepEqual(options({ price: '', price__conflict: [{ value: null, hlc: phone.hlc }, laptop] }), [[null, true], [7, false]], 'an empty cell is one value');
assert.equal(options({ price: 7 }), undefined);
assert.equal(options({ price: 7, price__conflict: null }), undefined, 'settled');
assert.equal(options({ price: 7, price__conflict: 'not a list' }), undefined);

const rows = [row({ price: 7, price__conflict: [phone, laptop] }), row({ price: 7, price__conflict: [phone, laptop] }), { id: 'pen', full_name: 'Pen', full_name__conflict: [phone, laptop] } as DataRow];
assert.equal(conflictsIn(rows).length, 2, 'a node shown in two places counts once');
assert.deepEqual(conflictsIn(rows, { rowId: 'pen' }).map((conflict) => conflict.columnId), ['full_name']);
assert.equal(conflictsIn(rows, { rowId: 'book', columnId: 'full_name' }).length, 0);

assert.equal(timeOfEdit(phone.hlc)?.getTime(), 1796640000001);
assert.equal(timeOfEdit(''), undefined);
assert.equal(companionFieldName('price__conflict', () => 'Price'), 'the conflict in Price');
assert.equal(companionFieldName('price', () => 'Price'), undefined);
const entry = { op: 'row.patch', payload: { row_id: 'book', col_id: 'price__conflict', value: null } } as unknown as HistoryEntry;
assert.match(describeEdit(entry, {}, () => 'Price'), /^Settled the conflict in Price of /);
console.log('cell conflicts: all checks pass');
