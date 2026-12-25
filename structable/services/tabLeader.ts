// One of this browser's tabs does something for all of them (its `duties`): the one that holds a Web Lock. It does so
// until it closes; then the browser hands the lock to the next tab. A tab that the browser froze in the background keeps
// the lock but does nothing: whoever misses the leader asks for it (`check`) and, without an answer, takes its place.

import logger from '../utils/logger';

/** How long a leader may take to answer: one that is busy for a moment still leads. */
const ANSWER_MS = 3_000;
/** Whoever leads later than this after it asked to follows another tab. */
const FIRST_MS = 1_000;

const QUESTION = 'who leads?';
const ANSWER = 'I do';

export type Duties = {
  /** `isSuccessor`: another tab had them until now. */
  begin: (isSuccessor: boolean) => void;
  end: () => void;
};

/** What it needs of the browser. */
export type TabTools = {
  locks: Pick<LockManager, 'request'>;
  /** Reaches the other tabs' leaders of the same name; nobody else uses it. */
  channel: Pick<BroadcastChannel, 'postMessage' | 'onmessage'>;
};

export class TabLeader {
  private leads = false;
  private readonly startedAt = Date.now();
  /** Ends the waiting for the lock. */
  private waiting = new AbortController();
  private checking?: Promise<boolean>;
  private onAnswer = () => {};

  constructor(private readonly name: string, private readonly duties: Duties, private readonly tools: TabTools) {
    tools.channel.onmessage = ({ data }: MessageEvent) => {
      if (data === QUESTION && this.leads) tools.channel.postMessage(ANSWER);
      if (data === ANSWER) this.onAnswer();
    };
    this.waitForTurn();
  }

  get isLeading(): boolean {
    return this.leads;
  }

  /** The leader was not heard for a while: this tab takes its place, unless it answers. */
  check(): Promise<void> {
    if (this.leads) return Promise.resolve();
    this.checking ??= this.isLeaderThere().finally(() => { this.checking = undefined; });
    return this.checking.then((isThere) => {
      if (isThere || this.leads || this.waiting.signal.aborted) return;
      logger.warn({ name: this.name }, 'the leading tab does not answer (frozen?): this tab takes its place');
      this.waiting.abort();
      this.lead({ steal: true });
    });
  }

  private isLeaderThere(): Promise<boolean> {
    return new Promise((resolve) => {
      const giveUp = setTimeout(() => resolve(false), ANSWER_MS);
      this.onAnswer = () => { clearTimeout(giveUp); resolve(true); };
      this.tools.channel.postMessage(QUESTION);
    });
  }

  private waitForTurn(): void {
    this.waiting = new AbortController();
    this.lead({ signal: this.waiting.signal });
  }

  private lead(options: LockOptions): void {
    this.tools.locks.request(this.name, options, () => {
      this.begin();
      // Held until this tab closes, or another takes its place.
      return new Promise<never>(() => {});
    }).catch((error: unknown) => {
      // No longer waited for: this tab took the lead instead.
      if (options.signal?.aborted) return;
      if (!this.leads) {
        logger.error({ name: this.name, error: String(error) }, 'tabs cannot take turns here: this tab leads by itself');
        this.begin();
        return;
      }
      logger.info({ name: this.name }, 'another tab leads now');
      this.leads = false;
      this.duties.end();
      this.waitForTurn();
    });
  }

  private begin(): void {
    this.leads = true;
    this.duties.begin(Date.now() - this.startedAt > FIRST_MS);
  }
}
