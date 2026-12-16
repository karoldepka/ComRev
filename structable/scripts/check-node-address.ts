/** Checks the addresses of tables and nodes (services/nodeAddress.ts): npx tsx scripts/check-node-address.ts */
import assert from 'node:assert/strict';
import { itemHref, nodeAddress, nodeOfAddress, pagePath } from '../services/nodeAddress';
import { sharedLink } from '../services/sharing';

assert.equal(itemHref('mcon', 'jzO7-_x'), '/t/mcon/jzO7-_x');
assert.equal(nodeAddress('/t/mcon/old', 'new'), '/t/mcon/new');
assert.equal(nodeAddress('/t/mcon/old', null), '/t/mcon');
assert.equal(nodeAddress('/t/mcon/columns', 'group'), '/t/mcon/columns/group');
assert.equal(nodeAddress('/t/mcon/columns/group', null), '/t/mcon/columns');
assert.equal(nodeAddress('/', 'x'), '/tables/x');
assert.equal(nodeAddress('/', null), '/');
assert.equal(nodeAddress('/tables/x', null), '/tables');
assert.equal(pagePath('/t/mcon/x/'), '/t/mcon');

for (const [address, node] of [
  ['/t/mcon', null], ['/t/mcon/x', 'x'], ['/t/mcon/a%20b', 'a b'], ['/t/mcon/columns', null], ['/t/mcon/columns/g', 'g'],
  ['/tables/x', 'x'], ['/', null], ['/t/mcon?node=old', 'old'], ['/t/mcon?code=1', null],
] as const) {
  const { pathname, search } = new URL(address, 'http://x');
  assert.equal(nodeOfAddress(pathname, search), node, address);
}
// A node whose id is "columns" is not the table's columns page.
const columnsNode = new URL(itemHref('classes', 'columns'), 'http://x');
assert.equal(nodeOfAddress(columnsNode.pathname, columnsNode.search), 'columns');

const at = (pathname: string) => ({ origin: 'https://s.app', pathname });
assert.equal(sharedLink('mcon', ['n1'], at('/t/mcon/zoomed')), 'https://s.app/t/mcon/n1');
assert.equal(sharedLink('mcon', ['n1', 'n2'], at('/t/mcon/zoomed')), 'https://s.app/t/mcon');
assert.equal(sharedLink('tables', ['mcon'], at('/')), 'https://s.app/t/mcon');
console.log('node address checks passed');
