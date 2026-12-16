/** Checks formulas typed into cells: `npx tsx scripts/check-cell-formulas.ts`. */
import type { DataRow } from '../types/table';
import { cellFormulaField, evaluateCellFormula, formulaOfCell, isCellFormula } from '../services/cellFormula';

const RESULTS: [string, unknown][] = [
  ['=5 + 5', 10], ['= 2*5*3', 30], ['=-(5*4.2+2*36.7)', -94.4], ['=0.1+0.2', 0.3], ['=12 / -(2 + 1)', -4], ['=-SUM(1, 2)', -3], ['=3 - -2', 5], ['=7-2', 5], ['=+5 - 1', 4],
  ['=(-3)*-(1+1)', 6], ['="a-(b" & "-c"', 'a-(b-c'], ['=- 5', -5], ['=5,5 + 2', 7.5], ['=10/4', 2.5],
  ['=ROUND(19.99 * 1.23, 2)', 24.59], ['=sum(1, 2, 3)', 6], ['="a" & "b"', 'ab'], ['=-14.22-16*4.5-10.9', -97.12],
];
const ERRORS = ['=1/0', '=5 +', '=_.price * 2', '=price', '=nothing(1)'];

let failures = 0;
const check = (what: string, got: unknown, wanted: unknown) => {
  if (Object.is(got, wanted)) return;
  failures += 1;
  console.error(`FAILED ${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`);
};
for (const [text, wanted] of RESULTS) {
  const result = evaluateCellFormula(text);
  check(text, result.ok ? result.value : result.error, wanted);
}
for (const text of ERRORS) check(`${text} has an error`, evaluateCellFormula(text).ok, false);
for (const text of ['5 + 5', '', '=', '== heading ==']) check(`"${text}" is no formula`, isCellFormula(text), false);

const row = { money: 10, [cellFormulaField('money')]: '=5 + 5' } as unknown as DataRow;
check('formula of its value', formulaOfCell(row, 'money'), '=5 + 5');
check('formula of a value written over it', formulaOfCell({ ...row, money: 12 } as DataRow, 'money'), undefined);
console.log(failures === 0 ? `cell formulas: all ${RESULTS.length + ERRORS.length + 6} checks passed` : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
