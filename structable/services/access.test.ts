import { describe, expect, it } from 'vitest';
import { ACCESS_LEVELS, accessOfRow, allows, levelSaid, linkedTitle, PRIVATE_ITEM, rowOfFlagKey, whyNotAllowed, whyNotGrant } from './access';

describe('access levels', () => {
  it('each includes the ones before it', () => {
    ACCESS_LEVELS.forEach((level, index) => {
      expect(ACCESS_LEVELS.filter((needed) => allows(level, needed))).toEqual(ACCESS_LEVELS.slice(0, index + 1));
    });
    expect(ACCESS_LEVELS.some((needed) => allows('none', needed))).toBe(false);
  });

  it('nothing is held back before the level is known', () => {
    expect(allows(undefined, 'owner')).toBe(true);
    expect(whyNotAllowed(undefined, 'edit')).toBeNull();
  });

  it('a level the server leaves empty, or one not heard of here, is not known: it is not taken for no access', () => {
    expect(['', 'superuser', null, undefined, 3].map(levelSaid)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(['none', ...ACCESS_LEVELS].map(levelSaid)).toEqual(['none', ...ACCESS_LEVELS]);
  });

  it('commenting does not include adding notes', () => {
    expect(allows('comment', 'note')).toBe(false);
    expect(allows('note', 'comment')).toBe(true);
  });

  it('a row tells its own level where it differs from the table’s', () => {
    expect(accessOfRow({ id: 'a' }, 'view')).toBe('view');
    expect(accessOfRow({ id: 'a', my_level: 'edit' }, 'view')).toBe('edit');
    expect(accessOfRow({ id: 'a', my_level: 'none' }, 'edit')).toBe('none');
    expect(accessOfRow(undefined, 'owner')).toBe('owner');
  });

  it('a value of a column that happens to be called my_level is not taken for a level', () => {
    expect(accessOfRow({ id: 'a', my_level: 'beginner' }, 'edit')).toBe('edit');
  });

  it('a link to something the reader may not read shows as a private item, without its name or id', () => {
    expect(linkedTitle('Anna', true)).toBe('Anna');
    expect(linkedTitle('Anna', false)).toBe('Anna');
    expect(linkedTitle(undefined, true)).toBe(PRIVATE_ITEM);
    expect(linkedTitle(undefined, false)).toBe('…'); // still being found out: neither a name nor a verdict
  });

  it('says why something is not offered', () => {
    expect(whyNotAllowed('view', 'edit')).toBe('You can only read here, not change anything.');
    expect(whyNotAllowed('comment', 'note')).toBe('You can read and comment here, not add notes.');
    expect(whyNotAllowed('edit', 'admin')).toBe('Only its admins and owners can do that.');
    expect(whyNotAllowed('none', 'view')).toBe('This is no longer shared with you.');
    expect(whyNotAllowed('edit', 'edit')).toBeNull();
  });
});

describe('what the queue refuses before sending', () => {
  it('a flag key names its row, a header flag none', () => {
    expect([rowOfFlagKey('milk:due'), rowOfFlagKey('a:b:due'), rowOfFlagKey('header:due')]).toEqual(['milk', 'a:b', null]);
  });

  it('anyone with the link is changed by admins and owners only, and gets edit at most', () => {
    expect(whyNotGrant('edit', 'edit', 'public', { level: 'view', shareUpTo: 'none' }, false)).toMatch(/admins and owners/);
    expect(whyNotGrant('view', undefined, 'public', null, false)).toMatch(/admins and owners/);
    expect(whyNotGrant('admin', undefined, 'public', { level: 'admin', shareUpTo: 'none' }, false)).toMatch(/edit access at most/);
    expect(whyNotGrant('owner', undefined, 'public', { level: 'edit', shareUpTo: 'view' }, false)).toMatch(/edit access at most/);
    expect(whyNotGrant('admin', undefined, 'public', { level: 'edit', shareUpTo: 'none' }, false)).toBeNull();
    expect(whyNotGrant(undefined, undefined, 'public', { level: 'view', shareUpTo: 'none' }, false)).toBeNull();
  });

  it('below edit nobody shares; an editor only up to their right, never the right itself', () => {
    const give = (level: 'view' | 'comment' | 'edit' | 'admin', shareUpTo: 'none' | 'view' = 'none') => ({ level, shareUpTo });
    expect(whyNotGrant('note', undefined, 'email:a@x.org', give('view'), false)).not.toBeNull();
    expect(whyNotGrant('none', undefined, 'email:a@x.org', give('view'), false)).toBe('This is no longer shared with you.');
    expect(whyNotGrant('edit', 'none', 'email:a@x.org', give('view'), false)).toMatch(/not share it/);
    expect(whyNotGrant('edit', 'comment', 'email:a@x.org', give('edit'), false)).toMatch(/up to comment/);
    expect(whyNotGrant('edit', 'comment', 'email:a@x.org', give('comment'), false)).toBeNull();
    expect(whyNotGrant('edit', 'edit', 'email:a@x.org', give('edit', 'view'), false)).toMatch(/let others share/);
    expect(whyNotGrant('edit', undefined, 'email:a@x.org', give('view'), false)).toBeNull();
    expect(whyNotGrant('edit', undefined, 'email:a@x.org', give('admin'), false)).toMatch(/only an owner/i);
  });

  it('admins give below admin, owners anything, and everyone may give up their own', () => {
    expect(whyNotGrant('admin', undefined, 'email:a@x.org', { level: 'admin', shareUpTo: 'none' }, false)).toMatch(/only an owner/i);
    expect(whyNotGrant('admin', undefined, 'email:a@x.org', { level: 'edit', shareUpTo: 'edit' }, false)).toBeNull();
    expect(whyNotGrant('admin', undefined, 'email:a@x.org', null, false)).toBeNull();
    expect(whyNotGrant('owner', undefined, 'email:a@x.org', { level: 'owner', shareUpTo: 'none' }, false)).toBeNull();
    expect(whyNotGrant('view', undefined, 'user:me', null, true)).toBeNull();
    expect(whyNotGrant(undefined, undefined, 'email:a@x.org', { level: 'owner', shareUpTo: 'none' }, false)).toBeNull();
  });
});
