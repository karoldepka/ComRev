import { describe, expect, it } from 'vitest';
import { aiValueNote } from './aiNote';
import { MAX_CALLS_PER_ROUND, ask } from './agent';
import type { ChatModel, ChatReply, ChatRequest } from './chatModel';
import { fillSchema, jsonIn, parseFilledCells, parseNewColumns, parseNewNodes, type AiColumn, type AiNode } from './prompts';
import { runAiFill, type AiFillDeps, type AiFillEvent, type AiFillRequest } from './run';
import { pageAddress, rememberingWebAccess, runWebTool, type WebAccess } from './webTools';

const stars: AiColumn = { id: 'c_stars', name: 'Stars', kind: 'number' };
const docs: AiColumn = { id: 'c_docs', name: 'Has docs', kind: 'yes/no' };

/** A model answering from a script: each call takes the next reply (tool calls or JSON). */
function scriptedModel(replies: Partial<ChatReply>[]): ChatModel & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    name: 'test-model',
    requests,
    chat: async (request) => {
      requests.push(request);
      const reply = replies.shift() ?? { content: '{}' };
      return { content: reply.content ?? '', toolCalls: reply.toolCalls ?? [], message: { role: 'assistant', content: reply.content ?? '' } };
    },
  };
}

const web: WebAccess = {
  search: async (query) => ({ engine: 'test', results: [{ title: `About ${query}`, url: 'https://example.org/tokio', snippet: '28k stars' }] }),
  read: async (url) => ({ url, title: 'Tokio', text: 'Stars: 28,000', truncated: false }),
};

describe('reading the model’s answers', () => {
  it('finds the JSON in an answer with reasoning or code fences around it', () => {
    expect(jsonIn('<think>hmm {not this}</think>```json\n{"cells": []}\n```')).toEqual({ cells: [] });
    expect(jsonIn('no json here')).toBeNull();
    expect(jsonIn('{broken')).toBeNull();
  });

  it('takes the cells of the columns asked for, each once, leaving out "unknown" and other columns', () => {
    const cells = parseFilledCells({
      cells: [
        { column: 'stars', value: '28,000', note: 'From GitHub', sources: ['https://github.com/tokio-rs/tokio', 'javascript:alert(1)'] },
        { column: 'Stars', value: '1' },
        { column: 'Has docs', value: 'unknown', note: '' },
        { column: 'Licence', value: 'MIT' },
      ],
    }, [stars, docs]);
    expect(cells).toEqual([{ column: stars, text: '28,000', note: 'From GitHub', sources: ['https://github.com/tokio-rs/tokio'] }]);
  });

  it('takes new columns and nodes not named like ones there, up to the count asked for', () => {
    expect(parseNewColumns({ columns: [
      { name: 'Stars', type: 'number', description: '' },
      { name: 'License', type: 'text', description: 'SPDX id' },
      { name: 'First release', type: 'when', description: '' },
      { name: 'Third', type: 'text' },
    ] }, ['Name', 'stars'], 2)).toEqual([
      { name: 'License', kind: 'text', description: 'SPDX id' },
      { name: 'First release', kind: 'text', description: '' },
    ]);
    expect(parseNewNodes({ items: [{ name: 'tokio', note: 'x' }, { name: 'async-std', note: 'Another runtime', sources: ['https://a.b/c'] }, { name: 'N/A' }] }, ['Tokio'], 5))
      .toEqual([{ name: 'async-std', note: 'Another runtime', sources: ['https://a.b/c'] }]);
  });

  it('holds the model to the columns asked for', () => {
    expect(JSON.stringify(fillSchema([stars, docs]))).toContain('"enum":["Stars","Has docs"]');
  });
});

describe('the note on an AI-filled value', () => {
  it('says where the value comes from, escaped, with its sources and the model', () => {
    expect(aiValueNote('Counted <on> GitHub & co', ['https://a.b/?x=1&y=2'], 'qwen3:8b'))
      .toBe('Counted &lt;on&gt; GitHub &amp; co<br>Sources: https://a.b/?x=1&amp;y=2<br><i>Filled by AI (qwen3:8b)</i>');
    expect(aiValueNote('', [], 'm')).toBe('<i>Filled by AI (m)</i>');
  });
});

describe('asking with tools', () => {
  it('runs the tools the model calls, then takes its JSON answer', async () => {
    const model = scriptedModel([
      { toolCalls: [{ name: 'web_search', arguments: { query: 'tokio stars' } }] },
      { toolCalls: [{ name: 'read_page', arguments: { url: 'https://example.org/tokio' } }] },
      { content: '{"cells": [{"column": "Stars", "value": "28000", "note": "From the page"}]}' },
    ]);
    const ran: string[] = [];
    const answer = await ask({
      model, system: 's', prompt: 'p', tools: [{ type: 'function', function: { name: 'web_search' } }], schema: {}, maxRounds: 4,
      signal: new AbortController().signal,
      runTool: async (call) => { ran.push(call.name); return runWebTool(call, web, new AbortController().signal); },
      read: (json) => parseFilledCells(json, [stars]),
    });
    expect(ran).toEqual(['web_search', 'read_page']);
    expect(answer?.[0]?.text).toBe('28000');
    expect(model.requests[1]?.messages.at(-1)).toMatchObject({ role: 'tool', tool_name: 'web_search' });
    expect(String(model.requests[1]?.messages.at(-1)?.content)).toContain('https://example.org/tokio');
  });

  it('asks once more, held to the JSON shape, when the model answers in words', async () => {
    const model = scriptedModel([{ content: 'It has about 28k stars.' }, { content: '{"cells": [{"column": "Stars", "value": "28000", "note": ""}]}' }]);
    const answer = await ask({
      model, system: 's', prompt: 'p', tools: [{ type: 'function', function: { name: 'web_search' } }], schema: { type: 'object' }, maxRounds: 4,
      signal: new AbortController().signal, runTool: async () => '', read: (json) => (json ? parseFilledCells(json, [stars]) : null),
    });
    expect(answer?.length).toBe(1);
    expect(model.requests[1]?.format).toEqual({ type: 'object' });
    expect(model.requests[1]?.tools).toBeUndefined();
  });

  it('runs a few of the tools asked for at once, telling the model the others were not run', async () => {
    const calls = Array.from({ length: MAX_CALLS_PER_ROUND + 2 }, (_, index) => ({ name: 'web_search', arguments: { query: `q${index}` } }));
    const model = scriptedModel([{ toolCalls: calls }, { content: '{"cells": []}' }]);
    let ran = 0;
    await ask({
      model, system: 's', prompt: 'p', tools: [{ type: 'function', function: { name: 'web_search' } }], schema: {}, maxRounds: 4,
      signal: new AbortController().signal, runTool: async () => { ran++; return 'ok'; }, read: (json) => json,
    });
    expect(ran).toBe(MAX_CALLS_PER_ROUND);
    expect(String(model.requests[1]?.messages.at(-1)?.content)).toContain('Not run');
  });

  it('reads a page however the model writes its address (<…>, quotes, a #part), and nothing else', () => {
    expect(pageAddress('<https://en.wikipedia.org/wiki/SQLite#History>')).toBe('https://en.wikipedia.org/wiki/SQLite');
    expect(pageAddress(' "https://sqlite.org/about.html". ')).toBe('https://sqlite.org/about.html');
    expect(pageAddress('(https://en.wikipedia.org/wiki/Milvus_(vector_database)).')).toBe('https://en.wikipedia.org/wiki/Milvus_(vector_database)');
    expect(pageAddress('sqlite.org')).toBeNull();
    expect(pageAddress('file:///etc/passwd')).toBeNull();
  });

  it('a search or page asked for again in a run is not fetched again; a failed one is', async () => {
    let searches = 0;
    let fails = true;
    const counting: WebAccess = { ...web, search: async (query) => { searches++; if (fails) throw new Error('offline'); return web.search(query, new AbortController().signal); } };
    const remembering = rememberingWebAccess(counting);
    const signal = new AbortController().signal;
    await expect(remembering.search('Tokio', signal)).rejects.toThrow('offline');
    fails = false;
    await remembering.search('Tokio', signal);
    await remembering.search(' tokio ', signal);
    expect(searches).toBe(2);
  });

  it('a tool that fails tells the model, which can go on', async () => {
    const failing: WebAccess = { ...web, search: async () => { throw new Error('offline'); } };
    expect(await runWebTool({ name: 'web_search', arguments: { query: 'x' } }, failing, new AbortController().signal)).toContain('offline');
    expect(await runWebTool({ name: 'read_page', arguments: { url: 'file:///etc' } }, web, new AbortController().signal)).toContain('full address');
  });
});

describe('an AI fill run', () => {
  const node: AiNode = { id: 'n1', name: 'Tokio', path: [], known: [] };
  const request = (options: Partial<AiFillRequest['options']> = {}): AiFillRequest => ({
    tableName: 'Runtimes', nodes: [node], columns: [stars, docs], columnNames: ['Name', 'Stars', 'Has docs'], nodeNames: ['Tokio'], placePath: [], requiredColumns: [],
    options: { fillCells: true, addColumns: false, addRows: false, newColumns: 2, newRows: 2, onlyEmpty: true, instructions: '', ...options },
  });
  const depsWith = (model: ChatModel, filled = new Set<string>()) => {
    const written: string[] = [];
    const events: AiFillEvent[] = [];
    const deps: AiFillDeps = {
      model, web, today: '2026-12-21', signal: new AbortController().signal,
      addColumns: (specs) => specs.map((spec, index) => ({ id: `new${index}`, name: spec.name, kind: spec.kind })),
      addNodes: (specs) => specs.map((spec, index) => ({ id: `node${index}`, name: spec.name, path: [], known: [] })),
      addCompleteNode: (spec, cells) => {
        if (!cells.some((cell) => cell.column.id === stars.id)) return { missing: ['Stars'] };
        written.push(`${spec.name}:${cells.map((cell) => `${cell.column.id}=${cell.text}`).join()}`);
        return { missing: null, written: cells, refused: [] };
      },
      isEmpty: (nodeId, columnId) => !filled.has(`${nodeId}:${columnId}`),
      writeCells: (target, cells) => {
        written.push(...cells.map((cell) => `${target.id}:${cell.column.id}=${cell.text}`));
        return { written: cells, refused: [] };
      },
      onEvent: (event) => events.push(event),
    };
    return { deps, written, events };
  };

  it('fills only the empty cells, each with what the model found', async () => {
    const model = scriptedModel([{ content: '{"cells": [{"column": "Has docs", "value": "yes", "note": "docs.rs"}]}' }]);
    const { deps, written } = depsWith(model, new Set(['n1:c_stars']));
    const summary = await runAiFill(request(), deps);
    expect(written).toEqual(['n1:c_docs=yes']);
    expect(summary).toMatchObject({ cellsFilled: 1, problems: 0, stopped: false });
    expect(String(model.requests[0]?.messages[1]?.content)).not.toContain('"Stars"');
  });

  it('adds columns, then nodes, then fills the new nodes’ cells in the new columns too', async () => {
    const model = scriptedModel([
      { content: '{"columns": [{"name": "License", "type": "text", "description": "SPDX"}]}' },
      { content: '{"items": [{"name": "smol", "note": "A small runtime"}]}' },
      { content: '{"cells": [{"column": "License", "value": "MIT", "note": ""}]}' },
      { content: '{"cells": [{"column": "Stars", "value": "4000", "note": ""}, {"column": "License", "value": "Apache-2.0", "note": ""}]}' },
    ]);
    const { deps, written } = depsWith(model, new Set(['n1:c_stars', 'n1:c_docs']));
    const summary = await runAiFill(request({ addColumns: true, addRows: true }), deps);
    expect(summary).toMatchObject({ columnsAdded: 1, nodesAdded: 1, cellsFilled: 3 });
    expect(written).toEqual(['n1:new0=MIT', 'node0:c_stars=4000', 'node0:new0=Apache-2.0']);
  });

  it('where nodes must have a value, looks each new one up first and adds it with it, or not at all', async () => {
    const model = scriptedModel([
      { content: '{"items": [{"name": "smol", "note": "A small runtime"}, {"name": "embassy", "note": "For chips"}]}' },
      { content: '{"cells": [{"column": "Stars", "value": "4000", "note": ""}, {"column": "Has docs", "value": "yes", "note": ""}]}' },
      { content: '{"cells": [{"column": "Has docs", "value": "yes", "note": ""}]}' },
    ]);
    const { deps, written, events } = depsWith(model, new Set(['n1:c_stars', 'n1:c_docs']));
    const summary = await runAiFill({ ...request({ addRows: true }), requiredColumns: [stars] }, deps);
    expect(summary).toMatchObject({ nodesAdded: 1, cellsFilled: 2, problems: 0 });
    expect(written).toEqual(['smol:c_stars=4000,c_docs=yes']);
    expect(events).toContainEqual({ kind: 'log', text: '“embassy” not added: found no Stars, which is required here', tone: 'nothing' });
  });

  it('nodes found by searching: an answer in words after the search is asked again as JSON, not taken for none', async () => {
    const model = scriptedModel([
      { toolCalls: [{ name: 'web_search', arguments: { query: 'Rust async runtimes' } }] },
      { content: 'I have what I need.' },
      { content: '{"items": [{"name": "smol", "note": "A small runtime"}]}' },
    ]);
    const { deps } = depsWith(model);
    const summary = await runAiFill(request({ fillCells: false, addRows: true }), deps);
    expect(summary).toMatchObject({ nodesAdded: 1, problems: 0 });
    expect(model.requests.at(-1)?.format).toBeDefined();
  });

  it('stops when asked, keeping what was written', async () => {
    const controller = new AbortController();
    const model: ChatModel = { name: 'm', chat: async () => { controller.abort(); throw new DOMException('stopped', 'AbortError'); } };
    const { deps, written } = depsWith(model);
    const summary = await runAiFill(request(), { ...deps, signal: controller.signal });
    expect(summary.stopped).toBe(true);
    expect(written).toEqual([]);
  });

  it('a node that fails is noted and the others go on', async () => {
    const model = scriptedModel([]);
    let calls = 0;
    const flaky: ChatModel = { name: 'm', chat: async (chatRequest, signal) => {
      calls++;
      if (calls === 1) throw new Error('model crashed');
      return model.chat(chatRequest, signal);
    } };
    const second: AiNode = { id: 'n2', name: 'smol', path: [], known: [] };
    const { deps, events } = depsWith(flaky);
    const summary = await runAiFill({ ...request(), nodes: [node, second] }, deps);
    expect(summary.problems).toBe(1);
    expect(events.some((event) => event.kind === 'log' && event.tone === 'problem' && event.text.includes('Tokio'))).toBe(true);
    expect(calls).toBeGreaterThan(1);
  });
});
