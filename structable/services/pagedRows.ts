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

/**
 * One table page of `perPage` rows, fetched as parallel backend pages when perPage exceeds
 * the backend's per_page limit. `params` carries sort/filters; page and per_page are set here.
 */
export async function fetchTablePage(
  fetchPage: (params: URLSearchParams) => Promise<PagedResponse>,
  params: URLSearchParams,
  page: number,
  perPage: number,
): Promise<PagedResponse> {
  const size = backendPageSize(perPage);
  const chunkCount = perPage / size;
  const firstBackendPage = (page - 1) * chunkCount + 1;
  const responses = await Promise.all(Array.from({ length: chunkCount }, (_, index) => {
    const chunkParams = new URLSearchParams(params);
    chunkParams.set('page', String(firstBackendPage + index));
    chunkParams.set('per_page', String(size));
    return fetchPage(chunkParams);
  }));
  const errors = responses.flatMap((response) => response.errors ?? []);
  return {
    data: responses.flatMap((response) => response.data),
    total: responses[0]?.total ?? 0,
    page,
    per_page: perPage,
    ...(errors.length > 0 ? { errors } : {}),
  };
}
