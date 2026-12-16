/** Checks which failures are told calmly and which stand out (utils/problems.ts): npx tsx scripts/check-problems.ts */
import assert from 'node:assert/strict';
import { problemOf, type ProblemKind } from '../utils/problems';

const cases: [unknown, ProblemKind, string?][] = [
  [new TypeError('Failed to fetch'), 'connection'],
  ['NetworkError when attempting to fetch resource.', 'connection'],
  ['status: Unknown, message: "js api error: TypeError: Failed to fetch"', 'connection'],
  ['GET https://x/tables — no answer after 45 s', 'connection'],
  ['GET https://x/tables — HTTP 502: Bad Gateway', 'connection'],
  ['Unavailable: transport error', 'connection'],
  ['list_data_rows: store[neon] failed: timed out after 10s', 'connection'],
  ['PATCH https://x/tables/t — HTTP 400: {"error":"a formula needs a value"}', 'refused', 'a formula needs a value'],
  ['Could not read who has access (403): no access', 'refused', 'no access'],
  ['GET https://x/tables — HTTP 410: row was deleted', 'refused', 'row was deleted'],
  ['GET https://x/tables — HTTP 500: {"error":"column does not exist"}', 'unexpected', 'column does not exist'],
  ['status: Unknown, message: "no column \\"x\\" here", details: [], metadata: MetadataMap { headers: {} }', 'unexpected', 'no column "x" here'],
  [new TypeError("Cannot read properties of undefined (reading 'id')"), 'unexpected', "Cannot read properties of undefined (reading 'id')"],
  ['“a” cannot go into “b”: “b” is inside “a”', 'unexpected', '“a” cannot go into “b”: “b” is inside “a”'],
  ['one or more row classes do not exist in table \'nodes\': ["base"]', 'unexpected'],
];
for (const [error, kind, reason] of cases) {
  const problem = problemOf(error);
  assert.equal(problem.kind, kind, String(error));
  if (reason) assert.equal(problem.reason, reason);
  if (kind === 'connection') assert.doesNotMatch(problem.reason, /fetch|HTTP|status/);
}
console.log('problems: all checks pass');
