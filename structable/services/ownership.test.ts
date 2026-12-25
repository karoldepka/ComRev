import { describe, expect, it } from 'vitest';
import type { ApiTable } from '../types/table';
import { withoutOwner } from './ownership';

const table = (id: string, my_level: ApiTable['my_level'], public_level: ApiTable['public_level']): ApiTable =>
  ({ id, title: id, tagline: null, description: null, my_level, public_level });

describe('what the setup link offers to take over', () => {
  it('is what is open to everyone without being anybody’s', () => {
    const tables = [table('old', 'edit', 'edit'), table('mine', 'owner', 'none'), table('mine_shown_to_all', 'owner', 'view'), table('given_to_me', 'edit', 'none')];
    expect(withoutOwner(tables).map(({ id }) => id)).toEqual(['old']);
  });

  it('is nothing while a table’s access is not known (made on this device, not sent yet)', () => {
    expect(withoutOwner([table('new', undefined, undefined)])).toEqual([]);
  });
});
