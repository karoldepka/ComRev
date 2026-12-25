import { describe, expect, it } from 'vitest';
import { itemHref, nodeAddress, nodeOfAddress, pageAt, searchWithSlide, slideOfSearch } from './nodeAddress';

describe('addresses of nodes', () => {
  it('a node is its table’s page, zoomed into it', () => {
    expect(itemHref('t1', 'n1')).toBe('/t/t1/n1');
    expect(nodeOfAddress('/t/t1/n1', '')).toBe('n1');
    expect(nodeAddress('/t/t1/n1', null)).toBe('/t/t1');
  });
});

describe('the page of an address', () => {
  it.each([
    ['/', { kind: 'table', id: 'tables' }],
    ['/tables', { kind: 'table', id: 'tables' }],
    ['/tables/plan', { kind: 'table', id: 'tables' }],
    ['/t/plan', { kind: 'table', id: 'plan' }],
    ['/t/plan/n1', { kind: 'table', id: 'plan' }],
    ['/t/my%20plan', { kind: 'table', id: 'my plan' }],
    ['/t/plan/columns', { kind: 'columns', id: 'plan' }],
    ['/t/plan/columns/group', { kind: 'columns', id: 'plan' }],
    ['/b/sketch', { kind: 'board', id: 'sketch' }],
    ['/b', { kind: 'new-board' }],
    ['/t', null],
    ['/own', null],
    ['/tanstack', null],
  ])('%s', (path, page) => expect(pageAt(path)).toEqual(page));
});

describe('the slideshow in the address', () => {
  it('names the node shown, keeping the rest of the query', () => {
    expect(searchWithSlide('?f.stars=gt%3A5', 'n2')).toBe('?f.stars=gt%3A5&slide=n2');
    expect(searchWithSlide('?slide=n1&x=1', 'n2')).toBe('?slide=n2&x=1');
    expect(slideOfSearch('?x=1&slide=n2')).toBe('n2');
  });

  it('closed: no slide left in the address', () => {
    expect(searchWithSlide('?slide=n1', null)).toBe('');
    expect(searchWithSlide('?x=1&slide=n1', null)).toBe('?x=1');
    expect(slideOfSearch('?slide=')).toBeNull();
    expect(slideOfSearch('')).toBeNull();
  });
});
