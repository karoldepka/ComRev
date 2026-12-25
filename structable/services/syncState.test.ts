import { describe, expect, it } from 'vitest';
import { syncHeading, syncLabel, syncStateOf, type SyncFacts } from './syncState';

const calm: SyncFacts = { hasServer: true, connection: 'live', isDownloading: false, pendingCount: 0, refusedCount: 0, onlyHereCount: 0, storageFault: null };
const full = "the browser's storage is full";

describe('the sync status', () => {
  it('says synced only when nothing waits, nothing was refused and the server is heard', () => {
    expect(syncStateOf(calm)).toBe('synced');
    expect(syncLabel({ ...calm, pendingCount: 1 })).toBe('1 change pending');
    expect(syncLabel({ ...calm, refusedCount: 2, pendingCount: 1 })).toBe('2 changes refused');
    expect(syncLabel({ ...calm, connection: 'silent' })).toBe('Not connected');
    expect(syncLabel({ ...calm, connection: 'offline', pendingCount: 3 })).toBe('Offline · 3 changes saved here');
    expect(syncLabel({ ...calm, isDownloading: true })).toBe('Updating…');
  });

  it('puts changes that closing the tab would lose before everything else', () => {
    const lost = { ...calm, connection: 'offline', pendingCount: 5, refusedCount: 1, onlyHereCount: 2, storageFault: full } as const;
    expect(syncStateOf(lost)).toBe('unstored');
    expect(syncLabel(lost)).toBe('2 changes only in this tab');
    expect(syncHeading(lost)).toBe(`This device could not save 2 changes: ${full}. They are in this tab only, so keep it open until they are synced.`);
    expect(syncHeading({ ...lost, onlyHereCount: 1 })).toContain('1 change: ');
    expect(syncStateOf({ ...lost, hasServer: false })).toBe('unstored');
  });

  it('never promises that offline changes are saved here while they are not', () => {
    const offline = { ...calm, connection: 'offline' } as const;
    expect(syncHeading(offline)).toContain('Changes you make are saved on this device');
    expect(syncHeading({ ...offline, storageFault: full })).toContain(`can't save changes now (${full})`);
  });

  it('tells a server that is silent from a device that is offline', () => {
    expect(syncHeading({ ...calm, connection: 'silent', pendingCount: 1 })).toContain("The server can't be reached");
    expect(syncHeading({ ...calm, connection: 'offline', pendingCount: 1 })).toMatch(/^Offline\. 1 change saved on this device/);
  });
});
