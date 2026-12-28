'use client';

import { Upload } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import DialogCloseButton from '../ui/DialogCloseButton';
import SearchableSelect from '../ui/SearchableSelect';
import logger from '../../utils/logger';
import {
  guessTargets, IMPORT_FILE_TYPES, importFormatOf, importRows, isNumberColumnOf, outlineFileClipboard,
  type ImportColumn, type ImportTarget,
} from '../../services/importFile';
import type { NodeClipboard } from '../../services/appClipboard';
import { missingInWords, whyLeftOut } from './importRead';
import type { ImportCheck, ImportPlan } from './useImportFile';

type Props = {
  tableId: string;
  /** Where the nodes go, in words: 'at the end of the table', 'inside “Plans”'. */
  placeLabel: string;
  /** Columns a file column can go into (the name first). */
  columns: ImportColumn[];
  /** What an import would add and leave out. */
  check: (plan: ImportPlan) => ImportCheck;
  onImport: (plan: ImportPlan) => void;
  onClose: () => void;
};

type ReadFile =
  | { kind: 'rows'; name: string; rows: string[][] }
  | { kind: 'outline'; name: string; clipboard: NodeClipboard }
  | { kind: 'empty'; name: string };

const PREVIEW_ROWS = 3;
const SKIP = 'skip';
const NEW = 'new';
const targetValue = (target: ImportTarget): string => (target.kind === 'column' ? `column:${target.columnId}` : target.kind);
const targetOf = (value: string): ImportTarget => (value === NEW ? { kind: 'new' } : value === SKIP ? { kind: 'skip' } : { kind: 'column', columnId: value.slice('column:'.length) });
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

async function readFile(file: File, tableId: string): Promise<ReadFile> {
  const text = await file.text();
  const format = importFormatOf(file.name, text);
  if (format === 'outline') {
    const clipboard = outlineFileClipboard(text, tableId);
    return clipboard ? { kind: 'outline', name: file.name, clipboard } : { kind: 'empty', name: file.name };
  }
  const rows = importRows(text, format);
  return rows.length > 0 ? { kind: 'rows', name: file.name, rows } : { kind: 'empty', name: file.name };
}

/** Import a CSV, TSV, OPML, Markdown or text file into the table: rows into columns (matched, new or left out), or an outline. */
export default function ImportDialog({ tableId, placeLabel, columns, check, onImport, onClose }: Props) {
  const ids = useId();
  const [file, setFile] = useState<ReadFile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [hasHeader, setHasHeader] = useState(true);
  /** Targets the user chose, by `<has header>:<file column>` (the rest as guessed). */
  const [chosenTargets, setChosenTargets] = useState<Record<string, ImportTarget>>({});
  const [makesMissing, setMakesMissing] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  const fileRows = file?.kind === 'rows' ? file.rows : null;
  const headers = useMemo(() => {
    if (!fileRows) return [];
    return hasHeader ? fileRows[0] : fileRows[0].map((_, index) => `Column ${index + 1}`);
  }, [fileRows, hasHeader]);
  const dataRows = useMemo(() => (fileRows ? (hasHeader ? fileRows.slice(1) : fileRows) : []), [fileRows, hasHeader]);
  // Without names, the first column is the name and the others new columns.
  const guessed = useMemo((): ImportTarget[] => (hasHeader
    ? guessTargets(headers, columns)
    : headers.map((_, index) => (index === 0 ? { kind: 'column', columnId: 'full_name' } : { kind: 'new' }))), [headers, hasHeader, columns]);
  const targets = useMemo(() => guessed.map((target, index) => chosenTargets[`${hasHeader}:${index}`] ?? target), [guessed, chosenTargets, hasHeader]);
  const numberColumns = useMemo(() => headers.map((_, index) => isNumberColumnOf(dataRows.map((cells) => cells[index] ?? ''))), [headers, dataRows]);

  const choose = async (chosen: File | undefined) => {
    if (!chosen) return;
    setProblem(null);
    setChosenTargets({});
    setMakesMissing(false);
    const startedAt = performance.now();
    try {
      const read = await readFile(chosen, tableId);
      logger.info({ file: chosen.name, bytes: chosen.size, kind: read.kind, ms: Math.round(performance.now() - startedAt) }, 'import: file read');
      setFile(read);
    } catch (error) {
      logger.error({ error: String(error), file: chosen.name }, 'import: could not read the file');
      setProblem(`Could not read "${chosen.name}": ${String(error)}`);
    }
  };

  const options = (index: number) => [
    ...columns.map((column) => ({ value: `column:${column.id}`, label: column.label })),
    { value: NEW, label: `New column “${headers[index]?.trim() || `Column ${index + 1}`}”${numberColumns[index] ? ' (numbers)' : ''}` },
    { value: SKIP, label: 'Leave out' },
  ];
  const importedColumns = targets.filter((target) => target.kind !== 'skip').length;
  const plan = useMemo((): ImportPlan | null => {
    if (file?.kind === 'outline') return { kind: 'outline', fileName: file.name, clipboard: file.clipboard };
    return file?.kind === 'rows' ? { kind: 'rows', fileName: file.name, headers, rows: dataRows, targets, numberColumns, makeMissing: makesMissing } : null;
  }, [file, headers, dataRows, targets, numberColumns, makesMissing]);
  const checked = useMemo(() => (plan ? check(plan) : null), [plan, check]);
  const canImport = checked !== null && checked.count > 0 && !checked.whyNot && (file?.kind === 'outline' || importedColumns > 0);

  const submit = () => {
    if (!plan || !canImport) return;
    onImport(plan);
    onClose();
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog import-dialog" role="dialog" aria-modal="true" aria-label="Import a file" onMouseDown={(e) => e.stopPropagation()}>
        <DialogCloseButton onClose={onClose} />
        <h2 className="dialog-title">Import a file</h2>
        <p className="dialog-context">
          A spreadsheet (CSV, TSV) adds a node per row; an outline (OPML, Markdown or text list) adds its nodes nested. They go {placeLabel}; Ctrl+Z takes them back.
        </p>

        <label
          className={`import-drop${dragging ? ' import-drop-active' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void choose(e.dataTransfer.files[0]); }}
        >
          <Upload size={18} aria-hidden="true" />
          <span>{file ? file.name : 'Choose a file, or drop it here'}</span>
          <input type="file" accept={IMPORT_FILE_TYPES} className="sr-only" autoFocus onChange={(e) => void choose(e.target.files?.[0])} />
        </label>
        {problem && <p className="dialog-error" role="alert">{problem}</p>}
        {file?.kind === 'empty' && <p className="dialog-error" role="alert">“{file.name}” has nothing to import.</p>}

        {file?.kind === 'rows' && (
          <>
            <label className="dialog-check-row">
              <input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} />
              The first row holds the column names
            </label>
            <div className="import-columns" role="list" aria-label="Where each column of the file goes">
              {headers.map((header, index) => (
                <div key={`${ids}-${index}`} className="import-column" role="listitem">
                  <div className="import-column-source">
                    <strong>{header.trim() || `Column ${index + 1}`}</strong>
                    <span className="import-column-samples">
                      {dataRows.slice(0, PREVIEW_ROWS).map((cells) => cells[index]?.trim()).filter(Boolean).join(' · ') || 'empty'}
                    </span>
                  </div>
                  <SearchableSelect
                    label={`Where “${header.trim() || `Column ${index + 1}`}” goes`}
                    value={targets[index] ? targetValue(targets[index]) : SKIP}
                    options={options(index)}
                    onChange={(value) => setChosenTargets((previous) => ({ ...previous, [`${hasHeader}:${index}`]: targetOf(value) }))}
                  />
                </div>
              ))}
            </div>
          </>
        )}

        {file?.kind === 'outline' && (
          <ul className="import-outline-preview" aria-label="First nodes">
            {file.clipboard.rootIds.slice(0, PREVIEW_ROWS).map((rootId) => {
              const node = file.clipboard.nodes.find((candidate) => String(candidate['id']) === rootId);
              return <li key={rootId}>{String(node?.['full_name'] ?? '')}</li>;
            })}
          </ul>
        )}

        {checked && checked.missing.length > 0 && (
          <label className="dialog-check-row import-missing">
            <input type="checkbox" checked={makesMissing} onChange={(e) => setMakesMissing(e.target.checked)} />
            <span>Make {plural(checked.missing.length, 'node')} that the file names and that {checked.missing.length === 1 ? 'does' : 'do'} not exist yet: {missingInWords(checked.missing)}</span>
          </label>
        )}

        {checked?.whyNot && <p className="dialog-error" role="alert">{checked.whyNot}</p>}
        {checked && !checked.whyNot && checked.leftOut.length > 0 && (
          <p className="dialog-context" role="status">
            {plural(checked.leftOut.length, 'row')} will be left out: {whyLeftOut(checked.leftOut)}. You can copy {checked.leftOut.length === 1 ? 'it' : 'them'} afterwards.
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" className="dialog-btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="dialog-btn-primary" disabled={!canImport} onClick={submit}>
            {canImport ? `Import ${plural(checked.count, file?.kind === 'outline' ? 'node' : 'row')}` : 'Import'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
