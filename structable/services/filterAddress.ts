/**
 * A table's active filters in its page's address (`?filter.person=<id>,<id>&filter.q=wafle`), so a filtered view
 * can be shared as a link, survives a reload, and the address itself shows that rows are filtered out.
 * Other query parameters (a node, signing in's `?code=…`) are left alone.
 */
const FILTER_PREFIX = 'filter.';

const isFilterParam = (name: string): boolean => name.startsWith(FILTER_PREFIX) && name.length > FILTER_PREFIX.length;

/** The filters an address names; null when it names none (then the device's last filters apply). */
export function filtersOfSearch(search: string): Record<string, string> | null {
  const filters: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(search)) {
    if (isFilterParam(name) && value !== '') filters[name.slice(FILTER_PREFIX.length)] = value;
  }
  return Object.keys(filters).length > 0 ? filters : null;
}

const queryOf = (params: URLSearchParams): string => {
  const query = params.toString();
  return query ? `?${query}` : '';
};

/** `search` with its filter parameters replaced by `filters` (sorted, so the same filters give the same address). */
export function searchWithFilters(search: string, filters: Record<string, string>): string {
  const params = new URLSearchParams(search);
  for (const name of [...params.keys()]) if (isFilterParam(name)) params.delete(name);
  for (const key of Object.keys(filters).sort()) if (filters[key] !== '') params.set(`${FILTER_PREFIX}${key}`, filters[key]);
  return queryOf(params);
}

/** `url` (a path with or without a query) keeping the filter parameters of `fromSearch`: a new address, same filters. */
export function keepFilterParams(url: string, fromSearch: string): string {
  const [path, query = ''] = url.split('?');
  return `${path}${searchWithFilters(query, filtersOfSearch(fromSearch) ?? {})}`;
}

/** Writes `filters` into the current address in place (no new history entry: Back steps out of views, not filters). */
export function showFiltersInAddress(filters: Record<string, string>): void {
  const { pathname, search, hash } = window.location;
  const nextSearch = searchWithFilters(search, filters);
  if (nextSearch !== search) window.history.replaceState(window.history.state, '', `${pathname}${nextSearch}${hash}`);
}
