import { BehaviorSubject, distinctUntilChanged } from 'rxjs';
import { isFinalNo } from '../utils/problems';
import logger from '../utils/logger';

const FIRST_DELAY_MS = 2_000;
const LONGEST_DELAY_MS = 30_000;
/** After this long without a miss, the next one is asked again soon. */
const CALM_MS = 60_000;

type Ask = () => Promise<unknown>;

/**
 * The reads the server did not answer, where a copy kept on this device was shown instead. Such a copy is not the last
 * word: they are asked again, one at a time (a server under load is not asked for everything at once), until the server
 * answers; then `onAnswered` has the pages read anew. Without this a page that lost one read to a change of networks
 * went on showing the old copy, though everything after it worked.
 */
export class MissedReads {
  private readonly missed = new Map<string, Ask>();
  private readonly isMissing$ = new BehaviorSubject(false);
  /** Whether something on screen may be a copy only because the server did not answer. */
  readonly isBehind$ = this.isMissing$.pipe(distinctUntilChanged());
  private timer: ReturnType<typeof setTimeout> | undefined;
  private delayMs = FIRST_DELAY_MS;
  private lastMissAt = 0;
  private isAsking = false;

  constructor(
    private readonly onAnswered: () => void,
    /** A tab in the background asks when it is looked at (`hurry`). */
    private readonly isSeen: () => boolean = () => document.visibilityState !== 'hidden',
  ) {}

  /** The read of `path` was not answered; `ask` asks once more, and fails if there is no answer. */
  add(path: string, ask: Ask): void {
    if (Date.now() - this.lastMissAt > CALM_MS) this.delayMs = FIRST_DELAY_MS;
    this.lastMissAt = Date.now();
    this.missed.set(path, ask);
    this.schedule();
  }

  /** The server answered this read, whoever asked. */
  answered(path: string): void {
    if (this.missed.delete(path)) this.schedule();
  }

  /** The connection is back, or the page is looked at again: asks at once. */
  hurry(): void {
    this.delayMs = FIRST_DELAY_MS;
    clearTimeout(this.timer);
    this.timer = undefined;
    void this.askAgain();
  }

  /** What was read as someone else is of no use now. */
  forgetAll(): void {
    this.missed.clear();
    this.schedule();
  }

  private schedule(): void {
    this.isMissing$.next(this.missed.size > 0);
    if (this.missed.size === 0) {
      clearTimeout(this.timer);
      this.timer = undefined;
    } else if (this.timer === undefined && !this.isAsking) {
      this.timer = setTimeout(() => { this.timer = undefined; void this.askAgain(); }, this.delayMs);
      this.delayMs = Math.min(this.delayMs * 2, LONGEST_DELAY_MS);
    }
  }

  private async askAgain(): Promise<void> {
    if (this.isAsking || this.missed.size === 0 || !this.isSeen()) return;
    this.isAsking = true;
    let answers = 0;
    for (const [path, ask] of [...this.missed]) {
      // Answered to a page meanwhile, or missed anew.
      if (this.missed.get(path) !== ask) continue;
      const outcome = await ask().then(() => 'answered' as const, (error: unknown) => (isFinalNo(error) ? 'refused' : 'missed'));
      if (this.missed.get(path) !== ask) continue;
      this.missed.delete(path);
      if (outcome === 'answered') answers += 1;
      if (outcome !== 'missed') continue;
      // Last next time: one the server never answers must not keep the others waiting. Those would only wait too, now.
      this.missed.set(path, ask);
      break;
    }
    this.isAsking = false;
    logger.info({ answers, stillMissed: this.missed.size }, 'reads without an answer: asked again');
    this.schedule();
    if (answers > 0) this.onAnswered();
  }
}
