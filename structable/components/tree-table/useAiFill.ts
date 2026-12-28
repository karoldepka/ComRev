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
import { FULL_NAME_COL_ID, PARENT_CHILD_FIELD_ID, type Column, type TreeRow } from './columns';
import { listed } from './nesting';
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
  /** The nodes as they would be made there: with the classes they get. */
  nodesAsMade: (clipboard: NodeClipboard, parentId: string | null) => DataRow[];
  /** The required attributes a node to be made has no value for. */
  lackingRequired: (node: DataRow) => Column[];
  persistCellValue: (rowId: string, colId: string, value: unknown) => void;
  groupUndo: (label: string, run: () => void) => void;
};

const idOf = (row: DataRow) => String(row['id'] ?? '');

/** Nodes to be made with these values. */
const nodesClipboard = (tableId: string, values: DataRow[]): NodeClipboard => {
  const nodes = values.map((value, index): DataRow => ({ id: `ai${index}`, [PARENT_CHILD_FIELD_ID]: [], ...value }));
  return { mode: 'copy', tableId, when: Date.now(), rootIds: nodes.map(idOf), nodes };
};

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
  const parentId = options.zoomedNode ? idOf(options.zoomedNode) : null;
  /** What a new node here must have besides its name, and what of it the AI can't write. */
  const requiredHere = options.nodesAsMade(nodesClipboard(options.tableId, [{ [FULL_NAME_COL_ID]: 'new' }]), parentId).flatMap(options.lackingRequired);
  const requiredColumns = aiColumnsOf(requiredHere, options.descriptionOf);
  const beyondAi = requiredHere.filter((column) => !requiredColumns.some((other) => other.id === column.id)).map((column) => column.label);
  const whyNoRows = beyondAi.length === 0 ? null : `nodes here must have ${listed(beyondAi, 'and')}, which the AI can’t fill in`;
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
    const columnOf = (column: AiColumn): Column | undefined => madeColumns.get(column.id)
      ?? [...latest.current.columns, ...requiredHere].find((candidate) => candidate.id === column.id);
    /** The cells the model filled as stored values, each with its note; and why others could not be read. */
    const valuesOf = (cells: FilledCell[]) => {
      const values: { columnId: string; value: unknown; note: string }[] = [];
      const written: FilledCell[] = [];
      const refused: string[] = [];
      for (const cell of cells) {
        const column = columnOf(cell.column);
        const parsed = column ? parseCellText(column, cell.text) : { ok: false as const, reason: 'the column is gone' };
        if (!column || !parsed.ok) {
          refused.push(`${cell.column.name}: ${parsed.ok ? '' : parsed.reason}`);
          continue;
        }
        values.push({ columnId: column.id, value: parsed.value, note: aiValueNote(cell.note, cell.sources, setup.model.name) });
        written.push(cell);
      }
      return { values, written, refused };
    };
    const newNode = (spec: NewNodeSpec, cells: ReturnType<typeof valuesOf>['values'] = []): DataRow => ({
      [FULL_NAME_COL_ID]: spec.name, [valueNoteField(FULL_NAME_COL_ID)]: aiValueNote(spec.note, spec.sources, setup.model.name),
      ...Object.fromEntries(cells.flatMap(({ columnId, value, note }) => [[columnId, value], [valueNoteField(columnId), note]])),
    });

    return runAiFill({
      tableName: now.tableName,
      nodes,
      columns: scopeColumns,
      columnNames: now.columns.map((column) => column.label),
      nodeNames: now.treeRows.map((treeRow) => nameOfRow(treeRow.row)),
      placePath,
      requiredColumns,
      options: { ...fillOptions, addRows: fillOptions.addRows && !whyNoRows },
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
        const label = `AI fill: add ${specs.length === 1 ? `“${specs[0]?.name}”` : `${specs.length} nodes`}`;
        const ids = latest.current.importNodes(nodesClipboard(now.tableId, specs.map((spec) => newNode(spec))), parentId, label);
        return ids.map((id, index): AiNode => ({ id, name: specs[index]?.name ?? '', path: placePath, known: [] }));
      },
      addCompleteNode: (spec: NewNodeSpec, cells: FilledCell[]) => {
        const { values, written, refused } = valuesOf(cells);
        const clipboard = nodesClipboard(now.tableId, [newNode(spec, values)]);
        const missing = latest.current.nodesAsMade(clipboard, parentId).flatMap(latest.current.lackingRequired).map((column) => column.label);
        if (missing.length > 0) return { missing };
        latest.current.importNodes(clipboard, parentId, `AI fill: add “${spec.name}”`);
        return { missing: null, written, refused };
      },
      isEmpty: (nodeId, columnId) => {
        const row = latest.current.rowsRef.current.find((candidate) => idOf(candidate) === nodeId);
        const column = madeColumns.get(columnId) ?? latest.current.columns.find((candidate) => candidate.id === columnId);
        return !row || isEmptyValue(rowVal(row, columnId, column?.sourcePath));
      },
      writeCells: (node: AiNode, cells: FilledCell[]) => {
        const { values, written, refused } = valuesOf(cells);
        latest.current.groupUndo(`AI fill of “${node.name}”`, () => {
          for (const { columnId, value, note } of values) {
            latest.current.persistCellValue(node.id, columnId, value);
            latest.current.persistCellValue(node.id, valueNoteField(columnId), note);
          }
        });
        return { written, refused };
      },
    });
  };

  return { scopeText, place, whyNoRows, start };
}
