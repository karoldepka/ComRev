import logger from '../utils/logger';

const PREFIX = 'structable';

export type StoredSort = { col: string; dir: 'asc' | 'desc'; colType?: string };

function tableKey(tableId: string, name: string): string {
  return `${PREFIX}:${tableId}:${name}`;
}

function parse<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch (error) {
    logger.warn({ key, error: String(error) }, 'local preference unreadable; using the default');
    return fallback;
  }
}

function store(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Full or blocked storage: the preference lasts until reload, the page keeps working.
    logger.warn({ key, error: String(error) }, 'local preference not saved');
  }
}

/** The timer running on this device (any table), so it survives reloads and shows on every table. */
export type StoredRunningTimer = {
  period: { id: string; nodeTableId: string; nodeId: string; started: string; ended: string | null };
  nodeTitle: string;
};

const LINKS_KEY = `${PREFIX}:links:`;
/** Whether something kept (or changed by another tab) under `key` is someone's links. */
export const isLinksKey = (key: string): boolean => key.startsWith(LINKS_KEY);

export const localStore = {
  /**
   * Changes this device sent lately (sync client): a copy read before them still shows them after a reload,
   * until a live read has them. Any table; `T` is the sync client's sent-change entry.
   */
  getSentChanges: <T>(): T[] => parse(`${PREFIX}:sent-changes`, []),
  setSentChanges: (v: unknown[]) => store(`${PREFIX}:sent-changes`, v),

  /** What a visitor hid on this device (services/hiddenHere.ts). */
  getHiddenHere: (kind: string): string[] => parse(`${PREFIX}:hidden-here:${kind}`, []),
  setHiddenHere: (kind: string, v: string[]) => store(`${PREFIX}:hidden-here:${kind}`, v),

  /** The links a person opened on this device (services/links.ts). */
  getLinks: (person: string): string[] => parse(`${LINKS_KEY}${person}`, []),
  setLinks: (person: string, v: string[]) => store(`${LINKS_KEY}${person}`, v),

  /** When the browser was last asked to keep this site's storage (ms; 0: never). */
  getAskedToPersist: (): number => parse(`${PREFIX}:asked-to-persist`, 0),
  setAskedToPersist: (v: number) => store(`${PREFIX}:asked-to-persist`, v),

  /** "Move into…" also goes to the node's new place (this device's choice, any table). */
  getGoToMovedNode: (): boolean => parse(`${PREFIX}:go-to-moved-node`, false),
  setGoToMovedNode: (v: boolean) => store(`${PREFIX}:go-to-moved-node`, v),

  /** Search shows matching rows before matching columns (else columns first). */
  getSearchRowsFirst: (): boolean => parse(`${PREFIX}:search-rows-first`, false),
  setSearchRowsFirst: (v: boolean) => store(`${PREFIX}:search-rows-first`, v),

  getRunningTimer: (): StoredRunningTimer | null => parse(`${PREFIX}:running-timer`, null),
  setRunningTimer: (v: StoredRunningTimer | null) => store(`${PREFIX}:running-timer`, v),

  /** The code of an opened setup link, until it is used (services/ownership.ts). */
  getSetupCode: (): string | null => parse(`${PREFIX}:setup-code`, null),
  setSetupCode: (v: string | null) => store(`${PREFIX}:setup-code`, v),

  /** The cell shown when someone went to sign in, until they are back (services/signInReturn.ts). */
  getSignInPlace: (): { page: string; hash: string } | null => parse(`${PREFIX}:sign-in-place`, null),
  setSignInPlace: (v: { page: string; hash: string } | null) => store(`${PREFIX}:sign-in-place`, v),

  getColumnWidths: (tableId: string): Record<string, number>  => parse(tableKey(tableId, 'column-widths'), {}),
  setColumnWidths: (tableId: string, v: Record<string, number>) => store(tableKey(tableId, 'column-widths'), v),

  getColumnOrder: (tableId: string): string[]  => parse(tableKey(tableId, 'column-order'), []),
  setColumnOrder: (tableId: string, v: string[]) => store(tableKey(tableId, 'column-order'), v),


  getSort: (tableId: string): StoredSort | null => parse(tableKey(tableId, 'sort'), null),
  setSort: (tableId: string, v: StoredSort) => store(tableKey(tableId, 'sort'), v),
  /** The sort's "then by" levels (services/sortLevels.ts), after the first. */
  getThenBy: (tableId: string): StoredSort[] => parse(tableKey(tableId, 'then_by'), []),
  setThenBy: (tableId: string, v: StoredSort[]) => store(tableKey(tableId, 'then_by'), v),

  getFilters: (tableId: string): Record<string, string> => parse(tableKey(tableId, 'filters'), {}),
  setFilters: (tableId: string, v: Record<string, string>) => store(tableKey(tableId, 'filters'), v),

  getPerPage: (tableId: string): number | null => parse(tableKey(tableId, 'per-page'), null),
  setPerPage: (tableId: string, v: number) => store(tableKey(tableId, 'per-page'), v),

  /** 0 = no limit. */
  getMaxCellLines: (tableId: string): number | null => parse(tableKey(tableId, 'max-cell-lines'), null),
  setMaxCellLines: (tableId: string, v: number) => store(tableKey(tableId, 'max-cell-lines'), v),

  getDoneFilter: (tableId: string): 'all' | 'notdone' | 'done' => parse(tableKey(tableId, 'done-filter'), 'all'),
  setDoneFilter: (tableId: string, v: 'all' | 'notdone' | 'done') => store(tableKey(tableId, 'done-filter'), v),

  getInheritanceTreeView: (tableId: string): boolean => parse(tableKey(tableId, 'inheritance-tree'), false),
  setInheritanceTreeView: (tableId: string, v: boolean) => store(tableKey(tableId, 'inheritance-tree'), v),

  getShowRowNumbers: (tableId: string): boolean | null => parse(tableKey(tableId, 'show-row-numbers'), null),
  setShowRowNumbers: (tableId: string, v: boolean) => store(tableKey(tableId, 'show-row-numbers'), v),

  /**
   * This device's hidden attributes for a table; null: this device has no list of its own yet and
   * follows the synced one (services/deviceViewConfig.ts).
   */
  getDeviceHiddenColumns: (tableId: string): string[] | null => parse(tableKey(tableId, 'device-hidden-columns'), null),
  setDeviceHiddenColumns: (tableId: string, v: string[]) => store(tableKey(tableId, 'device-hidden-columns'), v),

  getShowAddColumn: (tableId: string): boolean | null => parse(tableKey(tableId, 'show-add-column'), null),
  setShowAddColumn: (tableId: string, v: boolean) => store(tableKey(tableId, 'show-add-column'), v),
};
