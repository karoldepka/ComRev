import { describe, expect, it } from 'vitest';
import { areSameColumns, sheetAddress, sheetLinkOf, sheetStatusText, spreadsheetIdOf, type SheetStatus } from './googleSheet';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdE';
const NOW = Date.parse('2027-01-01T12:00:00Z');

describe('the address of a sheet', () => {
  it('is known from wherever it was copied', () => {
    for (const address of [
      sheetAddress(ID), `https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`, `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=5`,
      `https://docs.google.com/spreadsheets/u/1/d/${ID}/edit`, `https://docs.google.com/a/example.com/spreadsheets/d/${ID}`, `  docs.google.com/spreadsheets/d/${ID} `, ID,
    ]) expect(spreadsheetIdOf(address), address).toBe(ID);
  });

  it('is not that of anything else', () => {
    for (const text of [
      '', 'my sheet', `https://docs.google.com/document/d/${ID}/edit`, `https://example.com/docs.google.com/spreadsheets/d/${ID}`,
      `https://docs.google.com/spreadsheets/d/e/2PACX-1v${ID}/pubhtml`, 'https://docs.google.com/spreadsheets/d/short/edit',
    ]) expect(spreadsheetIdOf(text), text).toBeUndefined();
  });
});

describe('how a table in a sheet stands', () => {
  const status = (given: Partial<SheetStatus>): SheetStatus =>
    ({ state: 'waiting', when_written: null, row_count: null, address: null, left_out: [], problem: null, when_tried_again: null, ...given });

  it('is told in a sentence', () => {
    const written = { when_written: '2027-01-01T11:55:00Z', row_count: 1 };
    expect(sheetStatusText(status({ state: 'up_to_date', ...written }), true, NOW)).toBe('Up to date: 1 row, written 5 min ago.');
    expect(sheetStatusText(status(written), true, NOW)).toBe('There are changes to write, in a few seconds. Last up to date 5 min ago.');
    expect(sheetStatusText(status({ state: 'failed', problem: 'the sheet is not shared', when_tried_again: '2027-01-01T12:05:00Z' }), true, NOW))
      .toBe('Not written: the sheet is not shared. Tried again in 5 min.');
  });

  it('never says it is up to date while nobody knows', () => {
    expect(sheetStatusText(null, true)).toBe('Waiting for the server…');
    expect(sheetStatusText(status({ state: 'up_to_date' }), false)).toMatch(/^Offline/);
  });
});

it('a setting that is no link is none', () => {
  expect(sheetLinkOf({ spreadsheet_id: ID })).toEqual({ spreadsheet_id: ID });
  for (const value of [null, undefined, 'x', {}]) expect(sheetLinkOf(value)).toBeUndefined();
});

it('left-out columns are compared in any order', () => {
  expect(areSameColumns(['a', 'b'], ['b', 'a'])).toBe(true);
  expect(areSameColumns(['a'], ['a', 'b'])).toBe(false);
});
