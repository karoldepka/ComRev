import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';

const session$ = new BehaviorSubject<{ user: { id: string } } | null>(null);
vi.mock('./auth', () => ({ session$ }));

const kept = new Map<string, string>();
const page = new EventTarget();
vi.stubGlobal('window', page);
vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } });

const { linksHeader, linksHeader$, showAddress, showLinks } = await import('./links');

beforeEach(() => {
  kept.clear();
  session$.next(null);
});

describe('the links a device shows', () => {
  it('are the ids it opened, each once, in an order that stays', () => {
    expect(linksHeader()).toBe('');
    expect(showLinks(['plan', 'task_1', 'plan'])).toBe(true);
    expect(showLinks(['plan'])).toBe(false);
    expect(showLinks(['jabłko, a'])).toBe(true);
    expect(linksHeader()).toBe('plan,task_1,jab%C5%82ko%2C%20a');
  });

  it('are at most 50: the oldest go', () => {
    showLinks(Array.from({ length: 50 }, (_, index) => `n${index}`));
    showLinks(['new']);
    const ids = linksHeader().split(',');
    expect([ids.length, ids[0], ids.at(-1)]).toEqual([50, 'n1', 'new']);
  });

  it('are the table of an address and the node in it', () => {
    showAddress('plan', { pathname: '/t/plan/shop', search: '' });
    expect(linksHeader()).toBe('plan,shop');
    expect(showAddress('plan', { pathname: '/t/plan', search: '' })).toBe(false);
  });

  it('are each person’s own, and heard of when they change, in another tab too', () => {
    const heard: string[] = [];
    const subscription = linksHeader$().subscribe((header) => heard.push(header));
    showLinks(['plan']);
    session$.next({ user: { id: 'ana' } });
    session$.next({ user: { id: 'ana' } });
    kept.set('structable:links:ana', '["shop"]');
    page.dispatchEvent(Object.assign(new Event('storage'), { key: 'structable:other' }));
    page.dispatchEvent(Object.assign(new Event('storage'), { key: 'structable:links:ana' }));
    session$.next(null);
    subscription.unsubscribe();
    expect(heard).toEqual(['', 'plan', '', 'shop', 'plan']);
  });
});
