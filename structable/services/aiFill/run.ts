/**
 * An AI fill run: new columns (asked for at once), then new nodes (looked up), then the cells of every node, one
 * node at a time (a local model does one thing at a time). Every change goes through the table like the user's own
 * (stored on the device first, synced, undoable), each value with its note: where it comes from.
 */
import logger from '../../utils/logger';
import { ask } from './agent';
import type { ChatModel } from './chatModel';
import {
  NEW_COLUMNS_SCHEMA, NEW_NODES_SCHEMA, answerWith, fillPrompt, fillSchema, newColumnsPrompt, newNodesPrompt, parseFilledCells,
  parseNewColumns, parseNewNodes, systemPrompt,
  type AiColumn, type AiNode, type FilledCell, type NewColumnSpec, type NewNodeSpec,
} from './prompts';
import { WEB_TOOLS, rememberingWebAccess, runWebTool, toolCallStep, type WebAccess } from './webTools';

export type AiFillOptions = {
  fillCells: boolean;
  addColumns: boolean;
  addRows: boolean;
  newColumns: number;
  newRows: number;
  /** Only cells still empty (else filled ones are looked up again and replaced). */
  onlyEmpty: boolean;
  instructions: string;
};

export type AiFillRequest = {
  tableName: string;
  /** The nodes whose cells to fill. */
  nodes: AiNode[];
  /** The columns to fill. */
  columns: AiColumn[];
  /** All columns' and shown nodes' names: examples for new ones, and not to suggest again. */
  columnNames: string[];
  nodeNames: string[];
  /** Where new nodes go: the names of the nodes above them, outermost first (none: the top level). */
  placePath: string[];
  /** What a new node must have: looked up before it is added; without all of it, it is not. */
  requiredColumns: AiColumn[];
  options: AiFillOptions;
};

export type AiFillEvent =
  | { kind: 'activity'; text: string }
  | { kind: 'log'; text: string; tone: 'done' | 'nothing' | 'problem' };

export type WrittenCells = { written: FilledCell[]; refused: string[] };

export type AiFillDeps = {
  model: ChatModel;
  /** Null: no web search (the model answers from what it knows). */
  web: WebAccess | null;
  addColumns: (specs: NewColumnSpec[]) => AiColumn[];
  addNodes: (specs: NewNodeSpec[]) => AiNode[];
  /** Adds a node with these cells, unless it would lack something required: then only says what (by name). */
  addCompleteNode: (spec: NewNodeSpec, cells: FilledCell[]) => (WrittenCells & { missing: null }) | { missing: string[] };
  /** Whether a cell is empty now (the user may have filled it meanwhile). */
  isEmpty: (nodeId: string, columnId: string) => boolean;
  /** Writes a node's cells (one undoable step): those written, and why others were not. */
  writeCells: (node: AiNode, cells: FilledCell[]) => WrittenCells;
  onEvent: (event: AiFillEvent) => void;
  today: string;
  signal: AbortSignal;
};

export type AiFillSummary = { columnsAdded: number; nodesAdded: number; cellsFilled: number; problems: number; stopped: boolean; ms: number };

/** Tool rounds per question: a search or two and a page or two. */
const MAX_ROUNDS = 4;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export async function runAiFill(request: AiFillRequest, given: AiFillDeps): Promise<AiFillSummary> {
  const deps: AiFillDeps = { ...given, web: given.web && rememberingWebAccess(given.web) };
  const started = performance.now();
  const summary: AiFillSummary = { columnsAdded: 0, nodesAdded: 0, cellsFilled: 0, problems: 0, stopped: false, ms: 0 };
  const { options } = request;
  let { columns, nodes } = request;
  const problem = (text: string, error?: unknown) => {
    summary.problems++;
    deps.onEvent({ kind: 'log', text, tone: 'problem' });
    logger.warn({ error: error === undefined ? undefined : String(error) }, `ai fill: ${text}`);
  };
  try {
    if (options.addColumns) {
      const added = await addColumns(request, deps).catch((error: unknown) => rethrowIfStopped(error, deps, () => problem('Could not get new columns', error)));
      columns = [...columns, ...(added ?? [])];
      summary.columnsAdded = added?.length ?? 0;
    }
    if (options.addRows) {
      const specs = await findNodes(request, deps).catch((error: unknown) => rethrowIfStopped(error, deps, () => problem('Could not get new nodes', error))) ?? [];
      if (request.requiredColumns.length > 0) {
        const wanted = [...request.requiredColumns, ...(options.fillCells ? columns : [])];
        for (const spec of specs) {
          deps.signal.throwIfAborted();
          const filled = await addComplete(request, spec, wanted, deps)
            .catch((error: unknown) => rethrowIfStopped(error, deps, () => problem(`Could not look up “${spec.name}”: ${errorText(error)}`, error))) ?? null;
          summary.nodesAdded += filled === null ? 0 : 1;
          summary.cellsFilled += filled ?? 0;
        }
      } else if (specs.length > 0) {
        const added = deps.addNodes(specs);
        deps.onEvent({ kind: 'log', text: `Added ${plural(added.length, 'node')}: ${added.map((node) => node.name).join(', ')}`, tone: 'done' });
        nodes = [...nodes, ...added];
        summary.nodesAdded = added.length;
      }
    }
    if (options.fillCells) {
      for (const node of nodes) {
        deps.signal.throwIfAborted();
        const filled = await fillNode(request, node, columns, deps)
          .catch((error: unknown) => rethrowIfStopped(error, deps, () => problem(`Could not fill “${node.name}”: ${errorText(error)}`, error)));
        summary.cellsFilled += filled ?? 0;
      }
    }
  } catch (error) {
    if (!deps.signal.aborted) throw error;
    summary.stopped = true;
  }
  summary.ms = Math.round(performance.now() - started);
  logger.info({ ...summary, model: deps.model.name }, 'ai fill: finished');
  return summary;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A failure from stopping ends the run; any other is noted and the run goes on. */
function rethrowIfStopped(error: unknown, deps: AiFillDeps, note: () => void): undefined {
  if (deps.signal.aborted) throw error;
  note();
  return undefined;
}

const toolsOf = (deps: AiFillDeps) => (deps.web ? WEB_TOOLS : []);
const runToolOf = (deps: AiFillDeps) => async (call: Parameters<typeof toolCallStep>[0]) => {
  deps.onEvent({ kind: 'activity', text: toolCallStep(call) });
  return deps.web ? runWebTool(call, deps.web, deps.signal) : 'No tools here.';
};

async function addColumns(request: AiFillRequest, deps: AiFillDeps): Promise<AiColumn[]> {
  const { options } = request;
  deps.onEvent({ kind: 'activity', text: `Thinking of ${plural(options.newColumns, 'new column')}…` });
  const specs = await ask({
    model: deps.model, system: systemPrompt(deps.today, false), tools: [], runTool: runToolOf(deps), maxRounds: 0, signal: deps.signal,
    prompt: newColumnsPrompt(request.tableName, request.nodeNames, request.columnNames, options.newColumns, options.instructions),
    schema: NEW_COLUMNS_SCHEMA,
    read: answerWith('columns', (json) => parseNewColumns(json, request.columnNames, options.newColumns)),
  });
  if (!specs || specs.length === 0) {
    deps.onEvent({ kind: 'log', text: 'No new columns suggested', tone: 'nothing' });
    return [];
  }
  const added = deps.addColumns(specs);
  deps.onEvent({ kind: 'log', text: `Added ${plural(added.length, 'column')}: ${added.map((column) => column.name).join(', ')}`, tone: 'done' });
  return added;
}

async function findNodes(request: AiFillRequest, deps: AiFillDeps): Promise<NewNodeSpec[]> {
  const { options } = request;
  deps.onEvent({ kind: 'activity', text: `Looking for ${plural(options.newRows, 'new node')}…` });
  const specs = await ask({
    model: deps.model, system: systemPrompt(deps.today, Boolean(deps.web)), tools: toolsOf(deps), runTool: runToolOf(deps),
    maxRounds: MAX_ROUNDS, signal: deps.signal,
    prompt: newNodesPrompt(request.tableName, request.nodeNames, request.placePath.at(-1) ?? null, options.newRows, options.instructions),
    schema: NEW_NODES_SCHEMA,
    read: answerWith('items', (json) => parseNewNodes(json, request.nodeNames, options.newRows)),
  });
  if (!specs || specs.length === 0) {
    deps.onEvent({ kind: 'log', text: 'No new nodes found', tone: 'nothing' });
    return [];
  }
  return specs;
}

/** Looks up what a new node must have (and its other cells to fill), then adds it with them: how many; null: not added. */
async function addComplete(request: AiFillRequest, spec: NewNodeSpec, columns: AiColumn[], deps: AiFillDeps): Promise<number | null> {
  const wanted = columns.filter((column, index) => columns.findIndex((other) => other.id === column.id) === index);
  const cells = await lookUp(request, { id: '', name: spec.name, path: request.placePath, known: [] }, wanted, deps);
  const added = deps.addCompleteNode(spec, cells);
  if (added.missing) {
    deps.onEvent({ kind: 'log', text: `“${spec.name}” not added: found no ${added.missing.join(', no ')}, which is required here`, tone: 'nothing' });
    return null;
  }
  deps.onEvent({ kind: 'log', text: `Added “${spec.name}”: ${cellsText(added)}`, tone: 'done' });
  return added.written.length;
}

const cellsText = ({ written, refused }: WrittenCells) =>
  `${written.map((cell) => `${cell.column.name}: ${cell.text}`).join('; ') || 'nothing written'}${refused.length ? ` (not written: ${refused.join(', ')})` : ''}`;

/** What the model finds for a node's cells. */
async function lookUp(request: AiFillRequest, node: AiNode, wanted: AiColumn[], deps: AiFillDeps): Promise<FilledCell[]> {
  deps.onEvent({ kind: 'activity', text: `Looking up “${node.name}”…` });
  const cells = await ask({
    model: deps.model, system: systemPrompt(deps.today, Boolean(deps.web)), tools: toolsOf(deps), runTool: runToolOf(deps),
    maxRounds: MAX_ROUNDS, signal: deps.signal,
    prompt: fillPrompt(request.tableName, node, wanted, request.options.instructions),
    schema: fillSchema(wanted),
    read: answerWith('cells', (json) => parseFilledCells(json, wanted)),
  });
  deps.signal.throwIfAborted();
  return cells ?? [];
}

/** Looks up one node's cells (those still to fill) and writes them; how many were written. */
async function fillNode(request: AiFillRequest, node: AiNode, columns: AiColumn[], deps: AiFillDeps): Promise<number> {
  const wanted = request.options.onlyEmpty ? columns.filter((column) => deps.isEmpty(node.id, column.id)) : columns;
  if (wanted.length === 0) return 0;
  const cells = await lookUp(request, node, wanted, deps);
  // Cells the user filled while the model was looking stay as the user left them.
  const stillWanted = cells.filter((cell) => !request.options.onlyEmpty || deps.isEmpty(node.id, cell.column.id));
  if (stillWanted.length === 0) {
    deps.onEvent({ kind: 'log', text: `“${node.name}”: nothing found`, tone: 'nothing' });
    return 0;
  }
  const outcome = deps.writeCells(node, stillWanted);
  deps.onEvent({ kind: 'log', text: `“${node.name}”: ${cellsText(outcome)}`, tone: outcome.written.length ? 'done' : 'nothing' });
  return outcome.written.length;
}
