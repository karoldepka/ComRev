import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabLeader, type TabTools } from './tabLeader';

vi.mock('../utils/logger', () => ({ default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));

type Request = { tab: string; options: LockOptions; callback: () => Promise<unknown>; reject: (error: Error) => void };

/** One browser: a lock and a channel its tabs share. A frozen tab hears nothing. */
class Browser {
  private holder?: Request;
  private queue: Request[] = [];
  private readonly channels = new Map<string, TabTools['channel']>();
  private readonly frozen = new Set<string>();
  /** Who does the duties, as each tab was told: "ana begins", "ana succeeds", "ana ends". */
  readonly told: string[] = [];

  open(tab: string): TabLeader {
    const channel: TabTools['channel'] = {
      onmessage: null,
      postMessage: (data) => this.channels.forEach((other, name) => {
        if (name !== tab && !this.frozen.has(name)) other.onmessage?.call(other as BroadcastChannel, { data } as MessageEvent);
      }),
    };
    this.channels.set(tab, channel);
    const request = (_name: string, options: LockOptions, callback: () => Promise<unknown>) => new Promise((_resolve, reject) => {
      const asked: Request = { tab, options, callback, reject };
      options.signal?.addEventListener('abort', () => {
        this.queue = this.queue.filter((waiting) => waiting !== asked);
        reject(new DOMException('aborted', 'AbortError'));
      });
      if (options.steal) this.steal(asked);
      else { this.queue.push(asked); this.next(); }
    });
    const duties = {
      begin: (isSuccessor: boolean) => { this.told.push(`${tab} ${isSuccessor ? 'succeeds' : 'begins'}`); },
      end: () => { this.told.push(`${tab} ends`); },
    };
    return new TabLeader('stream', duties, { locks: { request } as unknown as TabTools['locks'], channel });
  }

  close(tab: string): void {
    this.channels.delete(tab);
    this.queue = this.queue.filter((waiting) => waiting.tab !== tab);
    if (this.holder?.tab === tab) this.holder = undefined;
    this.next();
  }

  freeze(tab: string): void { this.frozen.add(tab); }

  private steal(asked: Request): void {
    this.holder?.reject(new DOMException('stolen', 'AbortError'));
    this.holder = asked;
    void asked.callback();
  }

  private next(): void {
    if (this.holder) return;
    this.holder = this.queue.shift();
    void this.holder?.callback();
  }
}

describe('TabLeader', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('leads in the first tab, and in the next one when that closes', async () => {
    const browser = new Browser();
    const [ana, ben] = [browser.open('ana'), browser.open('ben')];
    expect([ana.isLeading, ben.isLeading]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(5_000);
    browser.close('ana');
    expect(browser.told).toEqual(['ana begins', 'ben succeeds']);
  });

  it('stays where it is while the leader answers', async () => {
    const browser = new Browser();
    browser.open('ana');
    const checking = browser.open('ben').check();
    await vi.advanceTimersByTimeAsync(10_000);
    await checking;
    expect(browser.told).toEqual(['ana begins']);
  });

  it('goes over from a frozen tab, which waits for its turn again once awake', async () => {
    const browser = new Browser();
    const [ana, ben] = [browser.open('ana'), browser.open('ben')];
    browser.freeze('ana');
    const checking = Promise.all([ben.check(), ben.check()]);
    await vi.advanceTimersByTimeAsync(10_000);
    await checking;
    expect(browser.told).toEqual(['ana begins', 'ben succeeds', 'ana ends']);
    expect([ana.isLeading, ben.isLeading]).toEqual([false, true]);
    browser.close('ben');
    expect(browser.told.at(-1)).toBe('ana succeeds');
  });

  it('leads by itself where tabs cannot take turns', async () => {
    const told: string[] = [];
    const locks = { request: () => Promise.reject(new DOMException('not here', 'SecurityError')) } as unknown as TabTools['locks'];
    new TabLeader('stream', { begin: () => { told.push('begins'); }, end: () => { told.push('ends'); } }, { locks, channel: { onmessage: null, postMessage: () => {} } });
    await vi.advanceTimersByTimeAsync(0);
    expect(told).toEqual(['begins']);
  });
});
