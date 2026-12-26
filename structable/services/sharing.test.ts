import { describe, expect, it } from 'vitest';
import { accessKey, accessLabel, broughtInBy, broughtInSplit, GIVABLE, isPublicIncrease, seedSharing, type SharedGrant } from './sharing';

const grant = (principal: string, given: Partial<SharedGrant> = {}): SharedGrant => ({
  table_id: 'nodes', row_id: 'plan', principal, level: 'view', inherited: false, email: null, when_created: '2026-12-25T00:00:00Z', ...given,
});
const names = (grants: SharedGrant[]) => grants.map((each) => each.principal);

describe('whom someone brought in', () => {
  const grants = [
    grant('user:ana', { level: 'owner' }),
    grant('user:bob', { who_created: 'ana' }),
    grant('email:cid@x.org', { who_created: 'bob', given_by_email: 'bob@x.org' }),
    grant('user:dan', { who_created: 'cid', given_by_email: 'cid@x.org' }),
    grant('public', { who_created: 'dan' }),
    grant('user:eve', { who_created: 'ana', given_by_email: 'ana@x.org' }),
    grant('user:far', { who_created: 'bob', inherited: true }),
  ];

  it('is everyone they gave access here, and whom those did', () => {
    expect(names(broughtInBy(grants, 'user:bob'))).toEqual(['email:cid@x.org', 'user:dan', 'public']);
  });

  it('is known by their email too', () => {
    expect(names(broughtInBy(grants, 'email:Bob@x.org'.toLowerCase()))).toEqual(['email:cid@x.org', 'user:dan', 'public']);
  });

  it('is nobody when they gave nothing, or it is not known who gave it', () => {
    expect(broughtInBy(grants, 'user:eve')).toEqual([]);
    expect(broughtInBy([grant('user:ana'), grant('public')], 'user:ana')).toEqual([]);
  });

  it('does not go round in circles', () => {
    const circle = [grant('user:ana', { who_created: 'bob' }), grant('user:bob', { who_created: 'ana' })];
    expect(names(broughtInBy(circle, 'user:ana'))).toEqual(['user:bob']);
  });
});

describe('what the Share dialog offers', () => {
  it('an editor may be given sharing up to every level below admin', () => {
    expect(GIVABLE.map(accessKey)).toEqual([
      'view', 'comment', 'note', 'edit', 'edit+view', 'edit+comment', 'edit+note', 'edit+edit', 'admin', 'owner',
    ]);
    expect(accessLabel({ level: 'edit', shareUpTo: 'comment' })).toBe('Can edit, and share for commenting');
    expect(accessLabel({ level: 'edit', shareUpTo: 'note' })).toBe('Can edit, and share for notes');
  });
});

describe('the Share dialog before who has access is read', () => {
  it('goes by the lowest level already known, not an owner’s by default', () => {
    expect(seedSharing(['edit', 'view'], 'comment')).toMatchObject({ my_level: 'view', my_share_up_to: 'comment', grants: [] });
    expect(seedSharing(['none'], undefined).my_level).toBe('none');
    expect(seedSharing([undefined, undefined], undefined).my_level).toBe('owner');
    expect(seedSharing([], undefined).my_level).toBe('owner');
  });

  it('previews opening anyone-with-the-link wider, not narrowing or closing it', () => {
    const at = (level: 'view' | 'comment' | 'edit') => ({ level, shareUpTo: 'none' as const });
    expect([isPublicIncrease(null, at('view')), isPublicIncrease(at('view'), at('edit')), isPublicIncrease(at('edit'), at('view')),
      isPublicIncrease(at('view'), at('view')), isPublicIncrease(at('view'), null)]).toEqual([true, true, false, false, false]);
  });

  it('names whom someone brought in even where theirs cannot be taken away here', () => {
    const grants = [
      grant('user:bob', { level: 'edit' }),
      grant('email:cid@x.org', { who_created: 'bob' }),
      grant('user:dan', { who_created: 'bob', level: 'admin' }),
    ];
    const split = broughtInSplit(grants, 'user:bob', (each) => each.level !== 'admin');
    expect([names(split.removable), names(split.staying)]).toEqual([['email:cid@x.org'], ['user:dan']]);
  });
});
