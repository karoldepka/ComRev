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
 * The changes that reached the server lately, of each cell the last one: laid over copies read before, so none seems
 * undone.
 */
export class RecentChanges {
  private readonly lastOfEach: Map<string, SentChange>;

  constructor(entries: SentChange[] = []) {
    this.lastOfEach = new Map(recentSent(entries, Date.now(), SENT_MEMORY_LIMIT).map((entry) => [entry.change.target, entry]));
  }

  add(change: QueuedChange, sentAt = Date.now()): void {
    this.lastOfEach.delete(change.target); // so it is put last, as sent last
    this.lastOfEach.set(change.target, { change, sentAt });
    this.forgetOld(sentAt);
  }

  /** Those from `time` on, in their order. */
  entriesSince(time: number): SentChange[] {
    return [...this.lastOfEach.values()].filter((entry) => entry.sentAt >= time);
  }

  since(time: number): QueuedChange[] {
    return this.entriesSince(time).map((entry) => entry.change);
  }

  /** The last `count`, the latest first. */
  latest(count: number): SentChange[] {
    this.forgetOld(Date.now());
    return [...this.lastOfEach.values()].slice(-count).reverse();
  }

  forgetAll(): void {
    this.lastOfEach.clear();
  }

  private forgetOld(now: number): void {
    for (const [target, { sentAt }] of this.lastOfEach) {
      if (this.lastOfEach.size <= SENT_MEMORY_LIMIT && now - sentAt < SENT_MEMORY_MS) return;
      this.lastOfEach.delete(target);
    }
  }
}

/** Those this device sent. Kept on it too (other tabs' included), so a reload's first paint already shows them. */
export class SentChanges extends RecentChanges {
  private notStored: SentChange[] = [];
  private readonly added$ = new Subject<void>();

  constructor(private readonly storage: SentStorage) {
    super(storage.read());
    this.added$.pipe(throttleTime(STORE_EVERY_MS, undefined, { leading: true, trailing: true })).subscribe(() => this.store());
  }

  override add(change: QueuedChange, sentAt = Date.now()): void {
    super.add(change, sentAt);
    this.notStored.push({ change, sentAt });
    this.added$.next();
  }

  /** Writes what is not on the device yet (also when the page may be about to go). */
  store(): void {
    if (this.notStored.length === 0) return;
    this.storage.write(recentSent([...this.storage.read(), ...this.notStored], Date.now(), STORED_LIMIT));
    this.notStored = [];
  }
}
