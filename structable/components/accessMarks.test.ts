import { describe, expect, it } from 'vitest';
import { accessMark } from './accessMarks';

describe('the marks next to a name', () => {
  it('a globe for everyone who can edit a public table, saying what the link gives', () => {
    for (const mine of ['edit', 'admin', 'owner'] as const) {
      expect(accessMark(mine, 'view')).toEqual({ publicLevel: 'view', limited: undefined, limitedTitle: undefined });
      expect(accessMark(mine, 'edit').publicLevel).toBe('edit');
    }
  });

  it('no globe when anyone with the link may not open it, or that is not known yet', () => {
    expect(accessMark('owner', 'none').publicLevel).toBeUndefined();
    expect(accessMark('owner', undefined).publicLevel).toBeUndefined();
  });

  it('a reader who may not edit is told what they may do; the globe still shows when it is public', () => {
    expect(accessMark('view', 'view')).toEqual({
      publicLevel: 'view', limited: 'View only', limitedTitle: 'You can only read here, not change anything.',
    });
    expect(accessMark('comment', 'none').limited).toBe('View and comment');
    expect(accessMark('note', 'none').limited).toBe('View and add notes');
    expect(accessMark(undefined, 'view').limited).toBeUndefined();
  });
});
