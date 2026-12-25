import { Subject, throttleTime } from 'rxjs';
import type { QueuedChange, SentChange } from './syncClient';

/** How long, and how many, sent changes are remembered for laying over older copies. */
export const SENT_MEMORY_MS = 30 * 60_000;
const SENT_MEMORY_LIMIT = 2_000;
/** Sent changes kept on the device across reloads (the newest; values can be long, so fewer than in RAM). */
const STORED_LIMIT = 300;
/** Writing them takes a while (the whole list, each time): a long queue going out writes them this often at most. */
const STORE_EVERY_MS = 1_000;

/** Sent changes (in the order they were sent) still worth knowing at `now`: of each cell the last edit, newest `limit`. */
export function recentSent(entries: SentChange[], now: number, limit: number): SentChange[] {
  const lastOfEach = new Map<string, SentChange>();
  for (const entry of entries) {
    if (now - entry.sentAt >= SENT_MEMORY_MS) continue;
    lastOfEach.delete(entry.change.target); // so it is put last, where the later one belongs
    lastOfEach.set(entry.change.target, entry);
  }
  return [...lastOfEach.values()].slice(-limit);
}

/** Where the list stays on the device; all tabs share it. */
type SentStorage = { read: () => SentChange[]; write: (entries: SentChange[]) => void };

/**
 * The changes this device sent lately, of each cell the last one: laid over copies read before they were sent, so none
 * seems undone. Kept on the device too (other tabs' included), so a reload's first paint already shows them.
 */
export class SentChanges {
  private readonly lastOfEach: Map<string, SentChange>;
  private notStored: SentChange[] = [];
  private readonly added$ = new Subject<void>();

  constructor(private readonly storage: SentStorage) {
    this.lastOfEach = new Map(recentSent(storage.read(), Date.now(), SENT_MEMORY_LIMIT).map((entry) => [entry.change.target, entry]));
    this.added$.pipe(throttleTime(STORE_EVERY_MS, undefined, { leading: true, trailing: true })).subscribe(() => this.store());
  }

  add(change: QueuedChange, sentAt = Date.now()): void {
    const entry = { change, sentAt };
    this.lastOfEach.delete(change.target); // so it is put last, as sent last
    this.lastOfEach.set(change.target, entry);
    this.forgetOld(sentAt);
    this.notStored.push(entry);
    this.added$.next();
  }

  /** Those sent at `time` or later, in the order they were sent. */
  since(time: number): QueuedChange[] {
    return [...this.lastOfEach.values()].filter((entry) => entry.sentAt >= time).map((entry) => entry.change);
  }

  /** The last `count`, the latest first. */
  latest(count: number): SentChange[] {
    this.forgetOld(Date.now());
    return [...this.lastOfEach.values()].slice(-count).reverse();
  }

  /** Writes what is not on the device yet (also when the page may be about to go). */
  store(): void {
    if (this.notStored.length === 0) return;
    this.storage.write(recentSent([...this.storage.read(), ...this.notStored], Date.now(), STORED_LIMIT));
    this.notStored = [];
  }

  private forgetOld(now: number): void {
    for (const [target, { sentAt }] of this.lastOfEach) {
      if (this.lastOfEach.size <= SENT_MEMORY_LIMIT && now - sentAt < SENT_MEMORY_MS) return;
      this.lastOfEach.delete(target);
    }
  }
}
