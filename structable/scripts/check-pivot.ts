/** Checks pivot tables: `npx tsx scripts/check-pivot.ts`. */
import assert from 'node:assert/strict';
import { computePivot, NOTHING_LABEL, parsePivot, type PivotSetup } from '../services/pivot';

type Row = Record<string, unknown>;
const rows: Row[] = [
  { person: 'Ola', money: 10, when: '2026-08-07' }, { person: 'Ola', money: -4, when: '2026-09-01' },
  { person: 'Jan', money: 0.1, when: '2026-08-08' }, { person: 'Jan', money: 0.2, when: '2026-08-30' },
  { person: null, money: 7, when: '' }, { person: 'Ewa', money: null, when: '2026-09-02' },
];
const read = (row: Row, fieldId: string) => row[fieldId];
const setup: PivotSetup = { rows: [{ fieldId: 'person' }], columns: [{ fieldId: 'when', by: 'month' }], values: [{ fieldId: 'money', aggregate: 'SUM' }, { aggregate: 'COUNTA' }], order: 'name' };
const names = (result: ReturnType<typeof computePivot>) => result.rowGroups.map((group) => group.labels[0]);
const keyOf = (...labels: string[]) => JSON.stringify(labels);

const pivot = computePivot(rows, setup, read);
assert.deepEqual(names(pivot), ['Ewa', 'Jan', 'Ola', NOTHING_LABEL]);
assert.deepEqual(pivot.columnGroups.map((group) => group.labels[0]), ['2026-08', '2026-09', NOTHING_LABEL]);
assert.deepEqual(pivot.totals(keyOf('Jan'), keyOf('2026-08')), [0.3, 2]);
assert.deepEqual(pivot.totals(keyOf('Jan'), keyOf('2026-09')), [null, null]);
assert.deepEqual(pivot.totals(keyOf('Ola')), [6, 2]);
assert.deepEqual(pivot.totals(undefined, keyOf('2026-08')), [10.3, 3]);
assert.deepEqual(pivot.totals(), [13.3, 6]);

assert.deepEqual(names(computePivot(rows, { ...setup, order: 'largest' }, read)), [NOTHING_LABEL, 'Ola', 'Jan', 'Ewa']);
// The average of everything is over the rows, not over the groups' averages.
assert.deepEqual(computePivot(rows, { ...setup, values: [{ fieldId: 'money', aggregate: 'AVERAGE' }] }, read).totals(), [2.66]);
const flat = computePivot(rows, { ...setup, rows: [], columns: [] }, read);
assert.deepEqual([flat.rowGroups, flat.columnGroups, flat.totals()], [[], [], [13.3, 6]]);
assert.deepEqual(computePivot([], setup, read).totals(), [null, null]);
assert.deepEqual(parsePivot(JSON.stringify(setup)), setup);
assert.equal(parsePivot('not json'), undefined);

const many = Array.from({ length: 50_000 }, (_, i) => ({ person: `p${i % 300}`, money: i % 17, when: `2026-${String(1 + (i % 12)).padStart(2, '0')}-01` }));
const started = performance.now();
computePivot(many, setup, read).totals();
console.log(`pivot: all checks pass; 50,000 rows in ${Math.round(performance.now() - started)} ms`);
