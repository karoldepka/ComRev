import { from, lastValueFrom } from 'rxjs';
import { mergeMap, toArray } from 'rxjs/operators';
import type { DataRow, PagedResponse } from '../types/table';

/** backend_rs clamps per_page to this. */
const BACKEND_MAX_PER_PAGE = 200;
/** How many backend pages of a whole table are asked for at a time. */
const PAGES_AT_ONCE = 6;

/** "Rows per page" that puts every row on one page. */
export const ALL_ROWS = 0;

/** How many table pages `total` rows make (at least one). */
export function pageCount(total: number, perPage: number): number {
  return perPage === ALL_ROWS ? 1 : Math.max(1, Math.ceil(total / perPage));
}

type Read<Answer> = (params: URLSearchParams) => Answer;
type Answers = (PagedResponse | undefined)[];

/** Largest page size within the backend limit that divides perPage, so one table page maps onto whole backend pages. */
function backendPageSize(perPage: number): number {
  for (let size = Math.min(perPage, BACKEND_MAX_PER_PAGE); size > 1; size--) {
    if (perPage % size === 0) return size;
  }
  return 1;
}

/** One backend page (as query params); `params` carries sort/filters. */
function backendPage(params: URLSearchParams, number: number, size: number): URLSearchParams {
  const page = new URLSearchParams(params);
  page.set('page', String(number));
  page.set('per_page', String(size));
  return page;
}

/** The backend pages that make up table page `page` of `perPage` rows. */
function backendPagesOf(params: URLSearchParams, page: number, perPage: number): URLSearchParams[] {
  const size = backendPageSize(perPage);
  const count = perPage / size;
  return Array.from({ length: count }, (_, index) => backendPage(params, (page - 1) * count + 1 + index, size));
}

/** Of every row, the backend pages still to be read after those `read`: the first one says how many there are. */
function furtherPages(params: URLSearchParams, read: Answers): URLSearchParams[] {
  const count = Math.max(0, pagesNeeded(read) - read.length);
  return Array.from({ length: count }, (_, index) => backendPage(params, read.length + 1 + index, BACKEND_MAX_PER_PAGE));
}

/** How many backend pages hold every row, as far as the ones `read` tell. */
function pagesNeeded(read: Answers): number {
  const last = read[read.length - 1];
  if (read.length === 0) return 1;
  if (!last || last.data.length === 0) return 0;
  const rowCount = read.reduce((sum, page) => sum + (page?.data.length ?? 0), 0);
  // At least one more while rows are missing: a page is short of those deleted here that the server still has.
  return rowCount >= last.total ? 0 : Math.max(Math.ceil(last.total / BACKEND_MAX_PER_PAGE), read.length + 1);
}

/** `read` of each page, a few at a time; the answers in the order of the pages. */
async function readInOrder(pages: URLSearchParams[], read: Read<Promise<PagedResponse | undefined>>): Promise<Answers> {
  const answers: Answers = [];
  await lastValueFrom(from(pages).pipe(
    mergeMap(async (page, index) => { answers[index] = await read(page); }, PAGES_AT_ONCE),
    toArray(),
  ));
  return answers;
}

async function readPages(read: Read<Promise<PagedResponse | undefined>>, params: URLSearchParams, page: number, perPage: number): Promise<Answers> {
  if (perPage !== ALL_ROWS) return Promise.all(backendPagesOf(params, page, perPage).map(read));
  // The first page says how many there are; rows added while the others are read may need one more.
  const answers: Answers = [];
  for (let next = furtherPages(params, answers); next.length > 0; next = furtherPages(params, answers)) {
    answers.push(...await readInOrder(next, read));
  }
  return answers;
}

/** The table page the backend pages make up; undefined when one is missing (no copy of it). */
function joinPages(answers: Answers, page: number, perPage: number): PagedResponse | undefined {
  if (!answers.every((answer) => answer !== undefined)) return undefined;
  const responses = answers as PagedResponse[];
  const data = responses.flatMap((response) => response.data);
  const errors = responses.flatMap((response) => response.errors ?? []);
  return {
    data,
    total: responses[0]?.total ?? 0,
    page,
    per_page: perPage === ALL_ROWS ? data.length : perPage,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

/**
 * One table page of `perPage` rows (ALL_ROWS: every row), fetched as several backend pages when it is larger than
 * those. `params` carries sort/filters; page and per_page are set here.
 * `peekPage` reads this tab's copies: the pages that came first then show what was changed here while the others
 * were still on their way (a node deleted meanwhile must not come back).
 */
export async function fetchTablePage(
  fetchPage: Read<Promise<PagedResponse>>,
  peekPage: Read<PagedResponse | undefined>,
  params: URLSearchParams,
  page: number,
  perPage: number,
): Promise<PagedResponse> {
  const fetched = await readPages(fetchPage, params, page, perPage);
  return peekTablePage(peekPage, params, page, perPage) ?? joinPages(fetched, page, perPage)!;
}

/** The same table page from copies only (`readPage` answers undefined for a page it has no copy of). */
export async function cachedTablePage(
  readPage: Read<Promise<PagedResponse | undefined>>,
  params: URLSearchParams,
  page: number,
  perPage: number,
): Promise<PagedResponse | undefined> {
  return joinPages(await readPages(readPage, params, page, perPage), page, perPage);
}

/** The same table page, synchronously from RAM copies; undefined unless every backend page is there. */
export function peekTablePage(
  peekPage: Read<PagedResponse | undefined>,
  params: URLSearchParams,
  page: number,
  perPage: number,
): PagedResponse | undefined {
  if (perPage !== ALL_ROWS) return joinPages(backendPagesOf(params, page, perPage).map(peekPage), page, perPage);
  const answers: Answers = [];
  for (let next = furtherPages(params, answers); next.length > 0; next = furtherPages(params, answers)) {
    answers.push(peekPage(next[0]));
  }
  return joinPages(answers, page, perPage);
}

/** Every row that `params` (sort, filters) asks for, in their order. */
export async function fetchEveryRow(fetchPage: Read<Promise<PagedResponse>>, params: URLSearchParams): Promise<DataRow[]> {
  return joinPages(await readPages(fetchPage, params, 1, ALL_ROWS), 1, ALL_ROWS)!.data;
}
