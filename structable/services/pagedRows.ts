import type { PagedResponse } from '../types/table';

/** backend_rs clamps per_page to this. */
const BACKEND_MAX_PER_PAGE = 200;

/** Largest page size within the backend limit that divides perPage, so one table page maps onto whole backend pages. */
function backendPageSize(perPage: number): number {
  for (let size = Math.min(perPage, BACKEND_MAX_PER_PAGE); size > 1; size--) {
    if (perPage % size === 0) return size;
  }
  return 1;
}

/** The backend pages (as query params) that make up table page `page`; `params` carries sort/filters. */
function backendPagesOf(params: URLSearchParams, page: number, perPage: number): URLSearchParams[] {
  const size = backendPageSize(perPage);
  const chunkCount = perPage / size;
  const firstBackendPage = (page - 1) * chunkCount + 1;
  return Array.from({ length: chunkCount }, (_, index) => {
    const chunkParams = new URLSearchParams(params);
    chunkParams.set('page', String(firstBackendPage + index));
    chunkParams.set('per_page', String(size));
    return chunkParams;
  });
}

function joinPages(responses: PagedResponse[], page: number, perPage: number): PagedResponse {
  const errors = responses.flatMap((response) => response.errors ?? []);
  return {
    data: responses.flatMap((response) => response.data),
    total: responses[0]?.total ?? 0,
    page,
    per_page: perPage,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

/**
 * One table page of `perPage` rows, fetched as parallel backend pages when perPage exceeds
 * the backend's per_page limit. `params` carries sort/filters; page and per_page are set here.
 * `peekPage` reads this tab's copies: the pages that came first then show what was changed here while the others
 * were still on their way (a node deleted meanwhile must not come back).
 */
export async function fetchTablePage(
  fetchPage: (params: URLSearchParams) => Promise<PagedResponse>,
  peekPage: (params: URLSearchParams) => PagedResponse | undefined,
  params: URLSearchParams,
  page: number,
  perPage: number,
): Promise<PagedResponse> {
  const fetched = await Promise.all(backendPagesOf(params, page, perPage).map(fetchPage));
  return peekTablePage(peekPage, params, page, perPage) ?? joinPages(fetched, page, perPage);
}

/** The same table page from copies only (`readPage` answers undefined for a page it has no copy of). */
export async function cachedTablePage(
  readPage: (params: URLSearchParams) => Promise<PagedResponse | undefined>,
  params: URLSearchParams,
  page: number,
  perPage: number,
): Promise<PagedResponse | undefined> {
  const responses = await Promise.all(backendPagesOf(params, page, perPage).map(readPage));
  return responses.every((response) => response !== undefined) ? joinPages(responses as PagedResponse[], page, perPage) : undefined;
}

/** The same table page, synchronously from RAM copies; undefined unless every backend page is there. */
export function peekTablePage(
  peekPage: (params: URLSearchParams) => PagedResponse | undefined,
  params: URLSearchParams,
  page: number,
  perPage: number,
): PagedResponse | undefined {
  const responses = backendPagesOf(params, page, perPage).map(peekPage);
  return responses.every((response) => response !== undefined) ? joinPages(responses as PagedResponse[], page, perPage) : undefined;
}
