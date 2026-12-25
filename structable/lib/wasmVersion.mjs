import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WASM_DIR = join(import.meta.dirname, '..', 'public', 'wasm');

/** What the sync WASM and its loader are now, as a short text that changes with their content only. */
export function readWasmVersion(directory = WASM_DIR) {
  const hash = createHash('sha256');
  for (const file of readdirSync(directory).filter((name) => /\.(js|wasm)$/.test(name)).sort()) {
    hash.update(file).update(readFileSync(join(directory, file)));
  }
  return hash.digest('hex').slice(0, 16);
}
