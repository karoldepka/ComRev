import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mantrasFromRows } from '../slides/mcon-rows';
import snapshot from '../slides/mcon.snapshot.json';

vi.mock('@/utils/api-config', () => ({ STRUCTABLE_API_BASE: 'http://structable.test' }));

const LIVE_ROW = { id: 'live1', full_name: 'Live mantra', categories: 'motivation' };

function pageResponse(rows: unknown[]): Response {
  return new Response(JSON.stringify({ data: rows, total: rows.length, page: 1, per_page: 200 }), {
    status: 200,
  });
}

async function loadModules() {
  vi.resetModules();
  return {
    content: await import('../slides/mcon-content'),
    configStore: await import('../config-store'),
  };
}

describe('mcon mantra loading', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses live Structable rows and caches them for offline use', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => pageResponse([LIVE_ROW]));
    vi.stubGlobal('fetch', fetchMock);
    const { content, configStore } = await loadModules();

    await content.loadMconMantras();

    expect(content.getMconMantras()).toEqual({ 'Live mantra': { categories: { motivation: {} } } });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/tables/mcon/data-rows?');
    await vi.waitFor(async () => {
      expect((await configStore.getCachedTableRows('mcon'))?.rows).toEqual([LIVE_ROW]);
    });
  });

  it('falls back to cached rows that are newer than the bundled snapshot', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const { content, configStore } = await loadModules();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2099-01-01T00:00:00Z'));
    await configStore.saveCachedTableRows('mcon', [LIVE_ROW]);

    await content.loadMconMantras();

    expect(Object.keys(content.getMconMantras())).toEqual(['Live mantra']);
  });

  it('prefers the bundled snapshot over an older cache', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const { content, configStore } = await loadModules();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2000-01-01T00:00:00Z'));
    await configStore.saveCachedTableRows('mcon', [LIVE_ROW]);

    await content.loadMconMantras();

    expect(content.getMconMantras()).toEqual(mantrasFromRows(snapshot.rows));
  });

  it('treats an empty live table as unavailable rather than showing nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => pageResponse([])));
    const { content } = await loadModules();

    await content.loadMconMantras();

    expect(content.getMconMantras()).toEqual(mantrasFromRows(snapshot.rows));
  });
});
