import { describe, expect, it } from 'vitest';
import { ACCESS_LEVELS, accessOfRow, allows, whyNotAllowed } from './access';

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

  it('says why something is not offered', () => {
    expect(whyNotAllowed('view', 'edit')).toBe('You can only read here, not change anything.');
    expect(whyNotAllowed('comment', 'note')).toBe('You can read and comment here, not add notes.');
    expect(whyNotAllowed('edit', 'admin')).toBe('Only its admins and owners can do that.');
    expect(whyNotAllowed('none', 'view')).toBe('This is no longer shared with you.');
    expect(whyNotAllowed('edit', 'edit')).toBeNull();
  });
});
