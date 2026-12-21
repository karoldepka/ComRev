/**
 * What the AI fill asks the model, the JSON shapes it must answer in, and reading those answers. Columns are named
 * to the model by their names (it reads names better than ids) and mapped back by them.
 */

/** A column the model can fill: its values are text it gives, read as the column's type (see parseCellText). */
export type AiColumnKind = 'text' | 'number' | 'yes/no' | 'date' | 'rating';
export type AiColumn = { id: string; name: string; kind: AiColumnKind; description?: string; ratingMax?: number };
/** A node to look up: its name, where it is, and its cells already known (column name, value as text). */
export type AiNode = { id: string; name: string; path: string[]; known: { column: string; text: string }[] };

export type FilledCell = { column: AiColumn; text: string; note: string; sources: string[] };
export type NewColumnSpec = { name: string; kind: Exclude<AiColumnKind, 'rating'>; description: string };
export type NewNodeSpec = { name: string; note: string; sources: string[] };

const NEW_COLUMN_KINDS = ['text', 'number', 'yes/no', 'date'] as const;
/** Answers meaning "not found": the cell stays empty. */
const NO_ANSWER = /^(|unknown|n\/?a|none|null|not (found|known|available)|-|—|\?)$/i;
const MAX_NOTE_CHARS = 600;
const MAX_SOURCES = 5;
const MAX_NAMES_SHOWN = 30;

const quoted = (text: string) => `"${text.replace(/\s+/g, ' ').trim()}"`;
const kindText = (column: AiColumn): string => {
  if (column.kind === 'rating') return `a rating from 1 to ${column.ratingMax ?? 5}`;
  if (column.kind === 'date') return 'a date, as YYYY-MM-DD';
  if (column.kind === 'yes/no') return 'yes or no';
  return column.kind;
};
const columnLine = (column: AiColumn) => `- ${quoted(column.name)}: ${kindText(column)}${column.description ? ` — ${column.description}` : ''}`;
const instructionsPart = (instructions: string) => (instructions.trim() ? `\nThe user asks: ${instructions.trim()}\n` : '');

/** The model's role: look facts up, cite them, invent nothing. */
export function systemPrompt(today: string, webSearch: boolean): string {
  return [
    'You fill in a table\'s cells with facts.',
    webSearch
      ? 'Use web_search to find facts and read_page to read a page; prefer official and recent sources. Search in few, precise steps.'
      : 'Answer from what you know for sure.',
    'Never invent a value: leave out any cell you found no good answer for.',
    `Today is ${today}.`,
  ].join(' ');
}

/** Asks for one node's cells in `columns`. */
export function fillPrompt(tableName: string, node: AiNode, columns: AiColumn[], instructions: string): string {
  const where = node.path.length > 0 ? ` (inside ${node.path.map(quoted).join(' › ')})` : '';
  const known = node.known.length > 0 ? `\nWhat is known about it:\n${node.known.map((cell) => `- ${cell.column}: ${cell.text}`).join('\n')}\n` : '';
  return [
    `Table ${quoted(tableName)}. The item: ${quoted(node.name)}${where}.`,
    known,
    `Find these values for it:\n${columns.map(columnLine).join('\n')}`,
    instructionsPart(instructions),
    'When you know them, answer with JSON: {"cells": [{"column": "<column name>", "value": "<the value>", "note": "<one or two sentences: where it comes from, what it means>", "sources": ["<address of each page it comes from>"]}]}.',
  ].join('\n');
}

export function fillSchema(columns: AiColumn[]): object {
  return {
    type: 'object',
    required: ['cells'],
    properties: {
      cells: {
        type: 'array',
        items: {
          type: 'object',
          required: ['column', 'value', 'note'],
          properties: {
            column: { type: 'string', enum: columns.map((column) => column.name) },
            value: { type: 'string' },
            note: { type: 'string' },
            sources: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  };
}

const namesList = (names: string[]) => names.slice(0, MAX_NAMES_SHOWN).map(quoted).join(', ') + (names.length > MAX_NAMES_SHOWN ? ', …' : '');

/** Asks for `count` new columns that would tell these nodes apart. */
export function newColumnsPrompt(tableName: string, nodeNames: string[], columnNames: string[], count: number, instructions: string): string {
  return [
    `Table ${quoted(tableName)} lists: ${namesList(nodeNames)}.`,
    `Its columns: ${columnNames.map(quoted).join(', ') || '(only the name)'}.`,
    instructionsPart(instructions),
    `Suggest ${count} new columns that would help compare these items: facts that can be looked up for each of them, not already in the table.`,
    'Answer with JSON: {"columns": [{"name": "<short column name>", "type": "text | number | yes/no | date", "description": "<what goes in it, one sentence>"}]}.',
  ].join('\n');
}

export const NEW_COLUMNS_SCHEMA = {
  type: 'object',
  required: ['columns'],
  properties: {
    columns: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'type', 'description'],
        properties: { name: { type: 'string' }, type: { type: 'string', enum: [...NEW_COLUMN_KINDS] }, description: { type: 'string' } },
      },
    },
  },
};

/** Asks for `count` more nodes like these (`place`: where they go, e.g. inside a node). */
export function newNodesPrompt(tableName: string, nodeNames: string[], place: string | null, count: number, instructions: string): string {
  return [
    `Table ${quoted(tableName)}${place ? `, inside ${quoted(place)},` : ''} lists: ${namesList(nodeNames) || '(nothing yet)'}.`,
    instructionsPart(instructions),
    `Find ${count} more items of the same kind that are not in the list yet.`,
    'Answer with JSON: {"items": [{"name": "<its name, as the list names them>", "note": "<why it belongs, one sentence>", "sources": ["<address of a page about it>"]}]}.',
  ].join('\n');
}

export const NEW_NODES_SCHEMA = {
  type: 'object',
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'note'],
        properties: { name: { type: 'string' }, note: { type: 'string' }, sources: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
};

/** The JSON object in a model's answer: without a reasoning part or code fences around it; null when there is none. */
export function jsonIn(content: string): unknown {
  const text = content.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

const itemsOf = (value: unknown, key: string): Record<string, unknown>[] => {
  const items = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(items) ? items.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
};
const textOf = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value).trim() : '');
const nameKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();
const sourcesOf = (value: unknown): string[] => (Array.isArray(value) ? value : [])
  .map(textOf).filter((url) => /^https?:\/\/\S+$/i.test(url)).slice(0, MAX_SOURCES);

/**
 * An answer read only when it has `key` (its shape): else it is none (null), and the model is asked once more, held
 * to the shape; a small model often says "I have what I need." after searching, which is no empty list.
 */
export const answerWith = <T>(key: string, parse: (json: object) => T) => (json: unknown): T | null =>
  (json && typeof json === 'object' && key in json ? parse(json) : null);

/** Whether an answered value means nothing was found. */
export const saysNothing = (text: string): boolean => NO_ANSWER.test(text.trim());

/** The cells answered for `columns` (others, and "unknown" ones, left out), each column once. */
export function parseFilledCells(answer: unknown, columns: AiColumn[]): FilledCell[] {
  const byName = new Map(columns.map((column) => [nameKey(column.name), column]));
  const filled = new Map<string, FilledCell>();
  for (const item of itemsOf(answer, 'cells')) {
    const column = byName.get(nameKey(textOf(item['column'])));
    const text = textOf(item['value']);
    if (!column || filled.has(column.id) || saysNothing(text)) continue;
    filled.set(column.id, { column, text, note: textOf(item['note']).slice(0, MAX_NOTE_CHARS), sources: sourcesOf(item['sources']) });
  }
  return [...filled.values()];
}

/** The new columns suggested (up to `count`), none named like a column there or another suggested one. */
export function parseNewColumns(answer: unknown, existingNames: string[], count: number): NewColumnSpec[] {
  const taken = new Set(existingNames.map(nameKey));
  const columns: NewColumnSpec[] = [];
  for (const item of itemsOf(answer, 'columns')) {
    const name = textOf(item['name']).slice(0, 80);
    const kind = NEW_COLUMN_KINDS.find((candidate) => candidate === textOf(item['type']).toLowerCase()) ?? 'text';
    if (!name || taken.has(nameKey(name))) continue;
    taken.add(nameKey(name));
    columns.push({ name, kind, description: textOf(item['description']).slice(0, 300) });
  }
  return columns.slice(0, count);
}

/** The new nodes suggested (up to `count`), none named like one there or another suggested one. */
export function parseNewNodes(answer: unknown, existingNames: string[], count: number): NewNodeSpec[] {
  const taken = new Set(existingNames.map(nameKey));
  const nodes: NewNodeSpec[] = [];
  for (const item of itemsOf(answer, 'items')) {
    const name = textOf(item['name']).slice(0, 200);
    if (!name || saysNothing(name) || taken.has(nameKey(name))) continue;
    taken.add(nameKey(name));
    nodes.push({ name, note: textOf(item['note']).slice(0, MAX_NOTE_CHARS), sources: sourcesOf(item['sources']) });
  }
  return nodes.slice(0, count);
}
