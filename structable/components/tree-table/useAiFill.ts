import { useRef } from 'react';
import type { AiFillStart } from '../AiFillDialog';
import { aiValueNote } from '../../services/aiFill/aiNote';
import type { AiColumn, AiNode, FilledCell, NewColumnSpec, NewNodeSpec } from '../../services/aiFill/prompts';
import { runAiFill } from '../../services/aiFill/run';
import type { NodeClipboard } from '../../services/appClipboard';
import { isEmptyValue } from '../../services/validation';
import { valueNoteField } from '../../services/valueNote';
import type { DataRow } from '../../types/table';
import { rowVal } from '../../utils/rowVal';
import { aiColumnsOf, aiFillScope, aiFillScopeText, aiNodeOf, columnTypeOfKind } from './aiFillScope';
import { cellCopyText, parseCellText } from './cellText';
import { FULL_NAME_COL_ID, type Column, type TreeRow } from './columns';
import { rowTitle } from './search';
import type { MakeColumn } from './useMakeColumn';

type Options = {
  tableId: string;
  tableName: string;
  treeRows: TreeRow[];
  selectedKeys: string[];
  /** The columns shown, in order. */
  columns: Column[];
  descriptionOf: (columnId: string) => string | undefined;
  /** The rows as they are now (the run reads them again after each slow step). */
  rowsRef: { current: DataRow[] };
  /** A linked node's name, from the table it lives in; undefined when this reader may not read it. */
  nameOfNode: (id: string) => string | undefined;
  /** A top-level node's ancestors the view does not show (a zoom, a filter match). */
  ancestorsOf: (rowId: string) => DataRow[];
  /** The node the view is zoomed into (new nodes go inside it). */
  zoomedNode: DataRow | undefined;
  makeColumn: MakeColumn;
  importNodes: (clipboard: NodeClipboard, parentId: string | null, label: string) => string[];
  persistCellValue: (rowId: string, colId: string, value: unknown) => void;
  groupUndo: (label: string, run: () => void) => void;
};

const idOf = (row: DataRow) => String(row['id'] ?? '');

/**
 * The table's side of an AI fill (services/aiFill/run.ts): what it covers, and its changes made like the user's
 * own: new columns as the Add column dialog makes them, new nodes as an import adds them, each node's values (with
 * their notes) as one undoable step. Reads the table as it is when each step runs, not as it was when the dialog opened.
 */
export function useAiFill(options: Options) {
  const latest = useRef(options);
  latest.current = options;

  const scope = aiFillScope(options.selectedKeys, options.treeRows, options.columns);
  const scopeColumns = aiColumnsOf(scope.columns, options.descriptionOf);
  const scopeText = aiFillScopeText(scope.treeRows.length, scopeColumns.map((column) => column.name), scope.selected);
  const place = options.zoomedNode ? `inside “${rowTitle(options.zoomedNode)}”` : 'at the top level';

  const start: AiFillStart = (fillOptions, setup) => {
    const now = latest.current;
    const rowById = new Map(now.rowsRef.current.map((row) => [idOf(row), row]));
    // Reference cells as the names of the nodes they link to.
    const nameOfId = (id: string) => { const row = rowById.get(id); return row ? rowTitle(row) : now.nameOfNode(id); };
    const textOf = (row: DataRow, column: Column) => cellCopyText(rowVal(row, column.id, column.sourcePath), nameOfId, column);
    const nameOfRow = (row: DataRow) => textOf(row, { id: FULL_NAME_COL_ID, label: '' }) || rowTitle(row);
    const pathOf = (treeRow: TreeRow) => {
      const ids = treeRow.pathKey.split('/').slice(0, -1);
      const above = now.ancestorsOf(ids[0] ?? treeRow.rowId);
      return [...above, ...ids.map((id) => rowById.get(id)).filter((row): row is DataRow => Boolean(row))].map(nameOfRow);
    };
    const nodes = scope.treeRows.map((treeRow) => aiNodeOf(treeRow.rowId, treeRow.row, pathOf(treeRow), now.columns, textOf, nameOfRow));
    const placePath = now.zoomedNode ? [...now.ancestorsOf(idOf(now.zoomedNode)), now.zoomedNode].map(nameOfRow) : [];
    // Columns made during the run: found here before the table shows them.
    const madeColumns = new Map<string, Column>();
    const columnOf = (column: AiColumn): Column | undefined =>
      madeColumns.get(column.id) ?? latest.current.columns.find((candidate) => candidate.id === column.id);

    return runAiFill({
      tableName: now.tableName,
      nodes,
      columns: scopeColumns,
      columnNames: now.columns.map((column) => column.label),
      nodeNames: now.treeRows.map((treeRow) => nameOfRow(treeRow.row)),
      place: now.zoomedNode ? nameOfRow(now.zoomedNode) : null,
      options: fillOptions,
    }, {
      ...setup,
      today: new Date().toISOString().slice(0, 10),
      addColumns: (specs: NewColumnSpec[]) => {
        let afterId = latest.current.columns.at(-1)?.id ?? null;
        return specs.map((spec) => {
          const column = latest.current.makeColumn(spec.name, columnTypeOfKind(spec.kind), afterId, spec.description || null, 'ai fill');
          madeColumns.set(column.id, column);
          afterId = column.id;
          return { id: column.id, name: spec.name, kind: spec.kind, ...(spec.description ? { description: spec.description } : {}) };
        });
      },
      addNodes: (specs: NewNodeSpec[]) => {
        const clipboard: NodeClipboard = {
          mode: 'copy', tableId: now.tableId, when: Date.now(),
          rootIds: specs.map((_, index) => `ai${index}`),
          nodes: specs.map((spec, index) => ({
            id: `ai${index}`, parent_child: [], [FULL_NAME_COL_ID]: spec.name,
            [valueNoteField(FULL_NAME_COL_ID)]: aiValueNote(spec.note, spec.sources, setup.model.name),
          })),
        };
        const label = `AI fill: add ${specs.length === 1 ? `“${specs[0]?.name}”` : `${specs.length} nodes`}`;
        const ids = latest.current.importNodes(clipboard, now.zoomedNode ? idOf(now.zoomedNode) : null, label);
        return ids.map((id, index): AiNode => ({ id, name: specs[index]?.name ?? '', path: placePath, known: [] }));
      },
      isEmpty: (nodeId, columnId) => {
        const row = latest.current.rowsRef.current.find((candidate) => idOf(candidate) === nodeId);
        const column = madeColumns.get(columnId) ?? latest.current.columns.find((candidate) => candidate.id === columnId);
        return !row || isEmptyValue(rowVal(row, columnId, column?.sourcePath));
      },
      writeCells: (node: AiNode, cells: FilledCell[]) => {
        const written: FilledCell[] = [];
        const refused: string[] = [];
        latest.current.groupUndo(`AI fill of “${node.name}”`, () => {
          for (const cell of cells) {
            const column = columnOf(cell.column);
            const parsed = column ? parseCellText(column, cell.text) : { ok: false as const, reason: 'the column is gone' };
            if (!column || !parsed.ok) {
              refused.push(`${cell.column.name}: ${parsed.ok ? '' : parsed.reason}`);
              continue;
            }
            latest.current.persistCellValue(node.id, column.id, parsed.value);
            latest.current.persistCellValue(node.id, valueNoteField(column.id), aiValueNote(cell.note, cell.sources, setup.model.name));
            written.push(cell);
          }
        });
        return { written, refused };
      },
    });
  };

  return { scopeText, place, start };
}
