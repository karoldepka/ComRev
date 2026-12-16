'use client';

import DialogCloseButton from '../ui/DialogCloseButton';
import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { toast } from 'sonner';
import { downloadExport, EXPORT_FORMATS, exportFileName, exportOutline, type ExportFormat, type ExportInput } from '../../services/exportOutline';
import logger from '../../utils/logger';
import { showProblem } from '../problemToast';

const FORMAT_KEY = 'structable.exportFormat';

/** The format picked last time on this device (a convenience: CSV when it can't be read). */
function rememberedFormat(): ExportFormat {
  try {
    const saved = localStorage.getItem(FORMAT_KEY);
    if (EXPORT_FORMATS.some((entry) => entry.format === saved)) return saved as ExportFormat;
  } catch (error) {
    logger.debug({ error: String(error) }, 'export: no remembered format');
  }
  return 'csv';
}

function rememberFormat(format: ExportFormat) {
  try {
    localStorage.setItem(FORMAT_KEY, format);
  } catch (error) {
    logger.debug({ error: String(error) }, 'export: could not remember the format');
  }
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tableTitle: string;
  /** The zoomed node's name: the export can be just what is under it. */
  zoomName?: string;
  /** What hidden here is left out of the export ('' when nothing is), said in the dialog. */
  leftOut: string;
  /** The rows and columns to export (reads the whole table; this device's copy when offline). */
  prepare: (onlyZoomed: boolean) => Promise<ExportInput>;
};

/** Download or copy the table (or the zoomed node) as CSV, Markdown, OPML or indented text. */
export default function ExportDialog({ open, onOpenChange, tableTitle, zoomName, leftOut, prepare }: Props) {
  const [format, setFormat] = useState<ExportFormat>(rememberedFormat);
  const [onlyZoomed, setOnlyZoomed] = useState(true);
  const [busy, setBusy] = useState(false);
  const zoomed = Boolean(zoomName) && onlyZoomed;
  const title = zoomed ? `${tableTitle} - ${zoomName}` : tableTitle;

  const run = async (action: 'download' | 'copy') => {
    const startedAt = performance.now();
    setBusy(true);
    rememberFormat(format);
    try {
      const { text, count } = exportOutline(format, await prepare(zoomed), title);
      const what = `${count === 1 ? '1 node' : `${count} nodes`} as ${EXPORT_FORMATS.find((entry) => entry.format === format)?.label}`;
      if (action === 'download') downloadExport(text, format, exportFileName(title, format));
      else await navigator.clipboard.writeText(text);
      const ms = Math.round(performance.now() - startedAt);
      logger.info({ format, action, count, ms }, 'export: done');
      toast.success(`${action === 'download' ? 'Downloaded' : 'Copied'} ${what} (${ms} ms).`, { id: 'export' });
      onOpenChange(false);
    } catch (error) {
      logger.error({ error: String(error), format, action }, 'export: failed');
      showProblem('Could not export', error, { id: 'export' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop">
          <Dialog.Content className="dialog export-dialog" onKeyDown={(e) => e.stopPropagation()}>
            <Dialog.Close asChild><DialogCloseButton /></Dialog.Close>
            <Dialog.Title className="dialog-title">Export</Dialog.Title>
            <Dialog.Description className="dialog-context">
              Every node with the columns shown, collapsed ones included{leftOut ? ` (${leftOut} left out)` : ''}.
            </Dialog.Description>
            {zoomName && (
              <div className="export-scope" role="radiogroup" aria-label="What to export">
                <label><input type="radio" checked={onlyZoomed} onChange={() => setOnlyZoomed(true)} /> Only under “{zoomName}”</label>
                <label><input type="radio" checked={!onlyZoomed} onChange={() => setOnlyZoomed(false)} /> The whole table</label>
              </div>
            )}
            <div className="export-formats" role="radiogroup" aria-label="Format">
              {EXPORT_FORMATS.map((entry) => (
                <label key={entry.format} className="export-format">
                  <input
                    type="radio"
                    name="export-format"
                    checked={format === entry.format}
                    onChange={() => setFormat(entry.format)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void run('download'); } }}
                  />
                  <span>
                    <span className="export-format-label">{entry.label}</span>
                    <span className="export-format-hint">{entry.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="dialog-actions">
              <button type="button" className="dialog-btn-secondary" disabled={busy} onClick={() => void run('copy')}>
                Copy
              </button>
              <button type="button" className="dialog-btn-primary" disabled={busy} onClick={() => void run('download')}>
                {busy ? 'Reading the table…' : 'Download'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
