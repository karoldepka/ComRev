import { afterEach, describe, expect, it, vi } from 'vitest';

/** apiBase as a page with `stored` under its override key would load it (it reads the key once, on load). */
async function loadedWith(stored: string | null) {
  vi.resetModules();
  vi.stubGlobal('window', { localStorage: { getItem: () => stored } });
  return import('./apiBase');
}

describe('the backend a device is pointed at (the tests’ one)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('takes a web address for both REST and gRPC-Web, without a trailing slash', async () => {
    const api = await loadedWith('https://test.158-101-20-214.sslip.io/');
    expect(api.BACKEND_OVERRIDE).toBe('https://test.158-101-20-214.sslip.io');
    expect(api.REST_BASE).toBe('https://test.158-101-20-214.sslip.io');
    expect(api.GRPC_BASE).toBe('https://test.158-101-20-214.sslip.io');
    expect(api.HAS_BACKEND).toBe(true);
  });

  it('takes nothing else: the build’s backend stays', async () => {
    for (const stored of [null, '', 'javascript:alert(1)', 'https://example.org/path', 'not a url']) {
      const api = await loadedWith(stored);
      expect(api.BACKEND_OVERRIDE).toBeNull();
      expect(api.REST_BASE).not.toContain('example.org');
    }
  });
});
