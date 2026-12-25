import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWasmVersion } from './wasmVersion.mjs';

let directory = '';
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'wasm-version-')); });
afterEach(() => rmSync(directory, { recursive: true }));
const write = (name: string, content: string) => writeFileSync(join(directory, name), content);

describe('the version of the sync WASM', () => {
  it('changes with the content of the WASM and its loader only', () => {
    write('sync_core.js', 'loader');
    write('sync_core_bg.wasm', 'code');
    const version = readWasmVersion(directory);
    expect(version).toMatch(/^[0-9a-f]{16}$/);
    write('sync_core.d.ts', 'types');
    write('sync_core.js', 'loader');
    expect(readWasmVersion(directory)).toBe(version);
    write('sync_core_bg.wasm', 'other code');
    expect(readWasmVersion(directory)).not.toBe(version);
  });
});
