'use client';

import { useCallback, useEffect, useState } from 'react';
import { readSheetStatus, writeSheetNow, type SheetRead } from '../services/googleSheet';
import logger from '../utils/logger';

const ASK_EVERY_MS = 2000;

/** How a table gets into its Google Sheet, asked every 2 s while it is shown. undefined: not known yet. */
export function useSheetStatus(tableId: string): { read: SheetRead | undefined; error: string | null; writeNow: () => void } {
  const [read, setRead] = useState<SheetRead>();
  const [error, setError] = useState<string | null>(null);
  const ask = useCallback(async (asking: (tableId: string) => Promise<SheetRead>) => {
    try {
      setRead(await asking(tableId));
      setError(null);
    } catch (reason) {
      logger.warn({ error: String(reason), tableId }, 'google sheet: its status could not be read');
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [tableId]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    // One after another: a slow answer never lets questions pile up.
    const askAgain = async () => {
      if (!document.hidden) await ask(readSheetStatus);
      if (!closed) timer = setTimeout(() => void askAgain(), ASK_EVERY_MS);
    };
    void askAgain();
    return () => { closed = true; clearTimeout(timer); };
  }, [ask]);

  return { read, error, writeNow: () => void ask(writeSheetNow) };
}
