/** Checks that filters go into a page's address and come back out, leaving other parameters alone. */
import assert from 'node:assert/strict';
import { filtersOfSearch, keepFilterParams, searchWithFilters } from '../services/filterAddress';

const started = performance.now();

assert.equal(filtersOfSearch(''), null, 'no filters named');
assert.equal(filtersOfSearch('?code=abc&node=x'), null, 'other parameters are not filters');
assert.deepEqual(filtersOfSearch('?filter.person=a1,b2&filter.q=wafle%20ry%C5%BC'), { person: 'a1,b2', q: 'wafle ryż' }, 'read back');

const written = searchWithFilters('?code=abc', { q: 'x y', person: 'a1,b2' });
assert.deepEqual(filtersOfSearch(written), { q: 'x y', person: 'a1,b2' }, 'round trip');
assert.equal(new URLSearchParams(written).get('code'), 'abc', 'other parameters kept');
assert.equal(searchWithFilters(written, {}), '?code=abc', 'clearing removes only the filters');
assert.equal(searchWithFilters('', {}), '', 'nothing: no question mark');
assert.equal(searchWithFilters('', { b: '1', a: '2' }), '?filter.a=2&filter.b=1', 'sorted: same filters, same address');

assert.equal(keepFilterParams('/t/abc/node1', '?filter.q=x&node=old'), '/t/abc/node1?filter.q=x', 'a zoom keeps filters, not the old node');
assert.equal(keepFilterParams('/t/abc?node=columns', '?filter.q=x'), '/t/abc?node=columns&filter.q=x', 'kept beside a node query');
assert.equal(keepFilterParams('/t/abc', ''), '/t/abc', 'no filters: plain address');

console.log(`filter address: all checks passed in ${Math.round(performance.now() - started)} ms`);
