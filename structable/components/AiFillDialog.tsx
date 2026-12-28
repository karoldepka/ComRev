'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBehaviorSubject } from '../hooks/useBehaviorSubject';
import { DEFAULT_SETTINGS, settings$, updateSetting } from '../services/settings';
import { RECOMMENDED_MODEL, RECOMMENDED_MODEL_SIZE, type AiFillPrefs } from '../services/aiFill/prefs';
import {
  modelCapabilities, ollamaChatModel, ollamaSetupHelp, ollamaStatus, type ChatModel, type OllamaStatus,
} from '../services/aiFill/chatModel';
import { serverWebAccess, type WebAccess } from '../services/aiFill/webTools';
import type { AiFillEvent, AiFillOptions, AiFillSummary } from '../services/aiFill/run';
import { formatDuration } from '../services/timeTracking';
import logger from '../utils/logger';
import { Spinner } from './Spinner';
import DialogCloseButton from './ui/DialogCloseButton';

/** The table's side of a run: which nodes and columns, and writing what the model finds. */
export type AiFillStart = (
  options: AiFillOptions,
  setup: { model: ChatModel; web: WebAccess | null; onEvent: (event: AiFillEvent) => void; signal: AbortSignal },
) => Promise<AiFillSummary>;

type Props = {
  /** What "Fill cells" covers, in words ("the 12 selected nodes, in Stars, License"). */
  scope: string;
  /** Where new nodes go, in words. */
  place: string;
  /** Why no nodes can be added here (null: they can). */
  whyNoRows: string | null;
  start: AiFillStart;
  onClose: () => void;
};

type LogLine = Extract<AiFillEvent, { kind: 'log' }>;
type Phase = { kind: 'setup' } | { kind: 'running'; startedAt: number } | { kind: 'finished'; summary: AiFillSummary };

const updatePrefs = (change: Partial<AiFillPrefs>) => updateSetting('aiFill', { ...settings$.value.aiFill, ...change });
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/**
 * AI fill: a local model (Ollama, on this computer) looks things up on the web and fills the table's cells, each
 * value with a note saying where it comes from; it can also add columns and nodes. Changes are the user's own
 * (stored on the device first, synced, undoable).
 */
export default function AiFillDialog({ scope, place, whyNoRows, start, onClose }: Props) {
  const prefs = useBehaviorSubject(settings$, DEFAULT_SETTINGS).aiFill;
  const [instructions, setInstructions] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' });
  const [activity, setActivity] = useState('');
  const [log, setLog] = useState<LogLine[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const status = useOllamaStatus(prefs.endpoint);
  const stopRef = useRef<AbortController | null>(null);
  const running = phase.kind === 'running';

  const stop = () => stopRef.current?.abort();
  const close = () => {
    stop();
    onClose();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (stopRef.current && !stopRef.current.signal.aborted) stop();
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => () => stopRef.current?.abort(), []);

  const run = async () => {
    const controller = new AbortController();
    stopRef.current = controller;
    setFailure(null);
    setLog([]);
    setPhase({ kind: 'running', startedAt: Date.now() });
    const onEvent = (event: AiFillEvent) => (event.kind === 'activity' ? setActivity(event.text) : setLog((lines) => [...lines, event]));
    try {
      const capabilities = await modelCapabilities(prefs.endpoint, prefs.model);
      const canUseTools = capabilities.length === 0 || capabilities.includes('tools');
      if (prefs.webSearch && !canUseTools) onEvent({ kind: 'log', text: `${prefs.model} cannot use tools: it answers from what it knows, without searching`, tone: 'problem' });
      const model = ollamaChatModel(prefs.endpoint, prefs.model, capabilities.includes('thinking') ? prefs.think : undefined);
      const summary = await start(
        { ...prefs, instructions },
        { model, web: prefs.webSearch && canUseTools ? serverWebAccess : null, onEvent, signal: controller.signal },
      );
      setPhase({ kind: 'finished', summary });
    } catch (error) {
      logger.error({ error: String(error) }, 'ai fill: the run failed');
      setFailure(error instanceof Error ? error.message : String(error));
      setPhase({ kind: 'setup' });
    } finally {
      setActivity('');
    }
  };

  const nothingChosen = !prefs.fillCells && !prefs.addColumns && (!prefs.addRows || whyNoRows !== null);
  const canStart = status?.ok === true && !nothingChosen && status.models.some((model) => model.name === prefs.model);

  const dialog = (
    <div className="dialog-backdrop" onClick={running ? undefined : close}>
      <div className="dialog ai-fill-dialog" role="dialog" aria-modal="true" aria-label="AI fill" onClick={(event) => event.stopPropagation()}>
        <DialogCloseButton onClose={close} />
        <h2 className="dialog-title">✦ AI fill</h2>
        {phase.kind === 'setup' && (
          <form className="ai-fill-form" onSubmit={(event) => { event.preventDefault(); if (canStart) void run(); }}>
            <WhatToDo prefs={prefs} scope={scope} place={place} whyNoRows={whyNoRows} />
            <div className="dialog-field">
              <label className="dialog-label" htmlFor="ai-fill-instructions">Instructions <span className="dialog-hint">(optional)</span></label>
              <textarea
                id="ai-fill-instructions"
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                rows={2}
                className="ai-fill-textarea"
                placeholder="e.g. Stars as on GitHub; the license as its SPDX id"
              />
            </div>
            <label className="ai-fill-check">
              <input type="checkbox" checked={prefs.webSearch} onChange={(event) => updatePrefs({ webSearch: event.target.checked })} />
              <span>Search the web <span className="dialog-hint">— searches and pages read go through Structable’s server (DuckDuckGo, Wikipedia)</span></span>
            </label>
            <ModelSection prefs={prefs} status={status} />
            {failure && <p className="dialog-error" role="alert">{failure}</p>}
            <div className="dialog-actions">
              <button type="button" className="dialog-btn-secondary" onClick={close}>Cancel</button>
              <button type="submit" className="dialog-btn-primary" disabled={!canStart} title={nothingChosen ? 'Choose what to do' : undefined}>Start</button>
            </div>
          </form>
        )}
        {phase.kind !== 'setup' && (
          <div className="ai-fill-result">
            {phase.kind === 'running' && <RunningLine activity={activity} startedAt={phase.startedAt} />}
            {phase.kind === 'finished' && <p className="ai-fill-summary" role="status">{summaryText(phase.summary)}</p>}
            <ul className="ai-fill-log" aria-label="What the AI did">
              {log.map((line, index) => <li key={index} data-tone={line.tone}>{line.text}</li>)}
            </ul>
            <div className="dialog-actions">
              {running
                ? <button type="button" className="dialog-btn-secondary" onClick={stop}>Stop</button>
                : <button type="button" className="dialog-btn-primary" onClick={onClose}>Close</button>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
  return typeof window !== 'undefined' ? createPortal(dialog, document.body) : null;
}

function summaryText(summary: AiFillSummary): string {
  const parts = [
    plural(summary.cellsFilled, 'cell') + ' filled',
    summary.columnsAdded ? `${plural(summary.columnsAdded, 'column')} added` : '',
    summary.nodesAdded ? `${plural(summary.nodesAdded, 'node')} added` : '',
    summary.problems ? plural(summary.problems, 'problem') : '',
  ].filter(Boolean);
  const how = `${summary.stopped ? 'Stopped' : 'Done'} after ${formatDuration(summary.ms / 1000)}: ${parts.join(', ')}.`;
  return summary.cellsFilled > 0 ? `${how} Each value’s note says where it comes from; Ctrl+Z undoes a node at a time.` : how;
}

function WhatToDo({ prefs, scope, place, whyNoRows }: { prefs: AiFillPrefs } & Pick<Props, 'scope' | 'place' | 'whyNoRows'>) {
  const addsRows = prefs.addRows && whyNoRows === null;
  const count = (key: 'newColumns' | 'newRows', label: string) => (
    <input
      type="number"
      min={1}
      max={20}
      className="ai-fill-count"
      aria-label={label}
      value={prefs[key]}
      onChange={(event) => updatePrefs({ [key]: Math.min(20, Math.max(1, Number(event.target.value) || 1)) })}
    />
  );
  return (
    <fieldset className="ai-fill-what">
      <legend className="dialog-label">What to do</legend>
      <label className="ai-fill-check">
        <input type="checkbox" checked={prefs.fillCells} onChange={(event) => updatePrefs({ fillCells: event.target.checked })} />
        <span>Fill cells <span className="dialog-hint">— {scope}</span></span>
      </label>
      {prefs.fillCells && (
        <label className="ai-fill-check ai-fill-sub">
          <input type="checkbox" checked={prefs.onlyEmpty} onChange={(event) => updatePrefs({ onlyEmpty: event.target.checked })} />
          <span>Only empty cells <span className="dialog-hint">(else filled ones are looked up again and replaced)</span></span>
        </label>
      )}
      <div className="ai-fill-check">
        <input id="ai-fill-add-columns" type="checkbox" checked={prefs.addColumns} onChange={(event) => updatePrefs({ addColumns: event.target.checked })} />
        <label htmlFor="ai-fill-add-columns">Add columns</label>
        {prefs.addColumns && count('newColumns', 'How many columns')}
        <span className="dialog-hint">— facts that tell these nodes apart</span>
      </div>
      <div className="ai-fill-check">
        <input id="ai-fill-add-rows" type="checkbox" checked={addsRows} disabled={whyNoRows !== null} aria-describedby="ai-fill-rows-hint" onChange={(event) => updatePrefs({ addRows: event.target.checked })} />
        <label htmlFor="ai-fill-add-rows">Add rows</label>
        {addsRows && count('newRows', 'How many rows')}
        <span id="ai-fill-rows-hint" className="dialog-hint">— {whyNoRows ? `not here: ${whyNoRows}` : `more nodes like these, ${place}`}</span>
      </div>
    </fieldset>
  );
}

/** Whether Ollama answers at `endpoint` (asked again when it changes); null while asking. */
function useOllamaStatus(endpoint: string): OllamaStatus | null {
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setStatus(null);
    const timer = window.setTimeout(() => {
      void ollamaStatus(endpoint, controller.signal).then((answer) => { if (!controller.signal.aborted) setStatus(answer); });
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [endpoint]);
  return status;
}

function ModelSection({ prefs, status }: { prefs: AiFillPrefs; status: OllamaStatus | null }) {
  const installed = status?.ok ? status.models : [];
  const names = [...new Set([...installed.map((model) => model.name), prefs.model, RECOMMENDED_MODEL])];
  const sizeOf = (name: string) => installed.find((model) => model.name === name)?.sizeBytes;
  const missing = status?.ok === true && !installed.some((model) => model.name === prefs.model);
  return (
    <details className="ai-fill-model" open={status?.ok === false || missing}>
      <summary>
        Model: <b>{prefs.model}</b> on this computer{' '}
        <span className="ai-fill-model-status" data-ok={status?.ok === true && !missing}>
          {status === null ? 'checking…' : !status.ok ? 'Ollama does not answer' : missing ? 'not installed' : 'ready'}
        </span>
      </summary>
      <div className="ai-fill-model-fields">
        <label className="dialog-field">
          <span className="dialog-label">Ollama’s address</span>
          <input type="url" value={prefs.endpoint} onChange={(event) => updatePrefs({ endpoint: event.target.value.trim() })} />
        </label>
        <label className="dialog-field">
          <span className="dialog-label">Model</span>
          <select className="ai-fill-select" value={prefs.model} onChange={(event) => updatePrefs({ model: event.target.value })}>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}{sizeOf(name) ? ` (${gigabytes(sizeOf(name) ?? 0)})` : ' (not installed)'}{name === RECOMMENDED_MODEL ? ' — recommended for 8 GB' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="ai-fill-check">
          <input type="checkbox" checked={prefs.think} onChange={(event) => updatePrefs({ think: event.target.checked })} />
          <span>Think before answering <span className="dialog-hint">(models that can: better, slower)</span></span>
        </label>
      </div>
      {status?.ok === false && (
        <ol className="ai-fill-help">
          {ollamaSetupHelp(window.location.origin).map((step) => <li key={step}>{step}</li>)}
        </ol>
      )}
      {missing && (
        <p className="ai-fill-help">
          Install it in a terminal: <code>ollama pull {prefs.model}</code>
          {prefs.model === RECOMMENDED_MODEL ? ` (${RECOMMENDED_MODEL_SIZE})` : ''}, then open this dialog again.
        </p>
      )}
    </details>
  );
}

function RunningLine({ activity, startedAt }: { activity: string; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <p className="ai-fill-activity" role="status">
      <Spinner /> <span>{activity || 'Starting…'}</span> <span className="dialog-hint">{formatDuration((now - startedAt) / 1000)}</span>
    </p>
  );
}
