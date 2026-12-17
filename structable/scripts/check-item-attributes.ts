/** Checks which items have which attributes, by class: npx tsx scripts/check-item-attributes.ts */
import assert from 'node:assert/strict';
import { attributeCheck } from '../components/tree-table/itemAttributes';
import { overlayColumns } from '../services/queuedOverlay';
import type { QueuedChange } from '../services/syncClient';
import { withColumnOwner, type ApiCustomColumn, type DataRow } from '../types/table';

// Product > Software > Assistant (nested), and Task.
const classRows = [['product', ['software']], ['software', ['assistant']], ['assistant', []], ['task', []]]
  .map(([id, children]) => ({ id, parent_child: children }) as unknown as DataRow);
const item = (...classes: string[]) => ({ id: classes.join(), classes }) as unknown as DataRow;
const column = (...owner_ids: string[]) => ({ id: 'price', owner_ids }) as unknown as ApiCustomColumn;
const has = attributeCheck({ viewId: 'product', viewClassIds: ['product'], classRows });

assert.equal(has(item('product'), column('product')), true);
assert.equal(has(item('assistant'), column('product')), true, 'inherited down the classes tree');
assert.equal(has(item('product'), column('assistant')), false, 'not up');
assert.equal(has(item('task'), column('product')), false);
assert.equal(has(item('task', 'software'), column('product')), true, 'one of its classes is enough');
assert.equal(has(item('task'), column('product', 'task')), true, 'a column of two classes');
assert.equal(has(item(), column('product')), true, 'an item of no class');
assert.equal(has(item('task'), column()), true, 'a built-in column');
assert.equal(has(item('task'), column('some_view')), true, "a view's own column");
assert.equal(attributeCheck({ viewId: 'product', viewClassIds: ['task'], classRows })(item('task'), column('product')), true, 'a view that shows other classes than its own');
assert.equal(attributeCheck({ viewId: 'x', viewClassIds: [], classRows: [] })(item('task'), column('product')), true, 'classes not loaded yet');

assert.deepEqual(withColumnOwner([column('product')], 'price', 'task')[0].owner_ids, ['product', 'task']);
const queued = (kind: string) => [{ kind, data: { table_id: 'columns', row_id: 'task', field_id: 'parent_child', item_id: 'price' } }] as unknown as QueuedChange[];
assert.deepEqual(overlayColumns([column('product')], 'product', queued('place_relation_item'))[0].owner_ids, ['product', 'task'], 'queued: shown before it is sent');
assert.deepEqual(overlayColumns([column('product', 'task')], 'product', queued('remove_relation_item'))[0].owner_ids, ['product']);


const created = [{ kind: 'create_custom_col', data: { id: 'size', title: 'Size', table_id: 'product', parent_ids: [] } }] as unknown as QueuedChange[];
const [size] = overlayColumns([], 'product', created);
assert.deepEqual([size.tree_parent_id, size.owner_ids], ['product', ['product']], 'a column made just now has its place (it can be moved)');

console.log('item attribute checks passed');
