/**
 * The model's tools: a web search and reading a page. The browser may not read other sites (CORS), so Structable's
 * server searches (DuckDuckGo, else Wikipedia) and reads for it (backend_rs/src/web_tools.rs).
 */
import { backendFetch, REST_BASE } from '../apiBase';
import logger from '../../utils/logger';
import type { ToolCallRequest, ToolSpec } from './chatModel';

export type SearchResult = { title: string; url: string; snippet: string };
export type SearchAnswer = { engine: string; results: SearchResult[] };
export type PageText = { url: string; title: string | null; text: string; truncated: boolean };
export type WebAccess = {
  search: (query: string, signal: AbortSignal) => Promise<SearchAnswer>;
  read: (url: string, signal: AbortSignal) => Promise<PageText>;
};

const RESULTS = 5;
/** Enough of a page for the facts near its top, little enough for a few pages in a small model's context. */
const PAGE_CHARS = 6_000;

async function getJson<T>(path: string, what: string, signal: AbortSignal): Promise<T> {
  const started = performance.now();
  const response = await backendFetch(`${REST_BASE}${path}`, { signal });
  if (!response.ok) throw new Error(`${what}: ${response.status} ${(await response.text()).slice(0, 200)}`);
  const answer = await response.json() as T;
  logger.info({ path: path.split('?')[0], ms: Math.round(performance.now() - started) }, `ai fill: ${what}`);
  return answer;
}

/** The server's search and page reading. */
export const serverWebAccess: WebAccess = {
  search: (query, signal) => getJson(`/web-search?${new URLSearchParams({ q: query, limit: String(RESULTS) })}`, 'web search', signal),
  read: (url, signal) => getJson(`/page-text?${new URLSearchParams({ url, max_chars: String(PAGE_CHARS) })}`, 'page read', signal),
};

export const WEB_SEARCH_TOOL: ToolSpec = {
  type: 'function',
  function: {
    name: 'web_search',
    description: 'Search the web. Gives the first results: each one\'s title, address and a short snippet.',
    parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string', description: 'What to search for' } } },
  },
};

export const READ_PAGE_TOOL: ToolSpec = {
  type: 'function',
  function: {
    name: 'read_page',
    description: 'Read a web page: its title and text (the first few thousand characters).',
    parameters: { type: 'object', required: ['url'], properties: { url: { type: 'string', description: 'The page\'s address (http or https)' } } },
  },
};

export const WEB_TOOLS = [WEB_SEARCH_TOOL, READ_PAGE_TOOL];

/** What a tool call does, in words for the progress list. */
export function toolCallStep(call: ToolCallRequest): string {
  const argument = (key: string) => String(call.arguments[key] ?? '').slice(0, 120);
  if (call.name === 'web_search') return `Searching the web: ${argument('query')}`;
  if (call.name === 'read_page') return `Reading ${argument('url')}`;
  return `Asked for an unknown tool: ${call.name}`;
}

export const searchAnswerText = (answer: SearchAnswer): string => (answer.results.length === 0
  ? 'No results.'
  : answer.results.map((result, index) => `${index + 1}. ${result.title} — ${result.url}${result.snippet ? `\n   ${result.snippet}` : ''}`).join('\n'));

export const pageAnswerText = (page: PageText): string =>
  `${page.title ?? page.url} (${page.url})\n\n${page.text || '(no text)'}${page.truncated ? '\n(The page goes on.)' : ''}`;

/**
 * A page's address as a model writes it, cleaned: without <…>, quotes or a full stop around it, nor the #part (the
 * same page); null when it is not a web address.
 */
export function pageAddress(written: string): string | null {
  let address = written.trim().replace(/^[<"'`([]+/, '').replace(/[>"'`\].,;:!?]+$/, '');
  // "(see https://…)": a closing bracket the address does not open is not part of it ("…/Milvus_(database)" is).
  const count = (bracket: string) => address.split(bracket).length - 1;
  while (address.endsWith(')') && count(')') > count('(')) address = address.slice(0, -1);
  address = address.replace(/#.*$/, '');
  return /^https?:\/\/\S+$/i.test(address) ? address : null;
}

/** Searches and pages already read in a run are not fetched again (a failure is: it may work the next time). */
export function rememberingWebAccess(web: WebAccess): WebAccess {
  const searches = new Map<string, Promise<SearchAnswer>>();
  const pages = new Map<string, Promise<PageText>>();
  const remembered = <T>(known: Map<string, Promise<T>>, key: string, fetchIt: () => Promise<T>): Promise<T> => {
    const asked = known.get(key) ?? fetchIt();
    known.set(key, asked);
    asked.catch(() => known.delete(key));
    return asked;
  };
  return {
    search: (query, signal) => remembered(searches, query.trim().toLowerCase(), () => web.search(query, signal)),
    read: (url, signal) => remembered(pages, url, () => web.read(url, signal)),
  };
}

/** Runs a tool call: its answer as text for the model (a failure too, so the model can try something else). */
export async function runWebTool(call: ToolCallRequest, web: WebAccess, signal: AbortSignal): Promise<string> {
  try {
    if (call.name === 'web_search') {
      const query = String(call.arguments['query'] ?? '').trim();
      return query ? searchAnswerText(await web.search(query, signal)) : 'Give a query to search for.';
    }
    if (call.name === 'read_page') {
      const url = pageAddress(String(call.arguments['url'] ?? ''));
      return url ? pageAnswerText(await web.read(url, signal)) : 'Give the page\'s full address (http or https).';
    }
    return `There is no tool "${call.name}"; use web_search or read_page.`;
  } catch (error) {
    if (signal.aborted) throw error;
    logger.warn({ tool: call.name, error: String(error) }, 'ai fill: a tool failed');
    return `That did not work: ${error instanceof Error ? error.message : String(error)}`;
  }
}
