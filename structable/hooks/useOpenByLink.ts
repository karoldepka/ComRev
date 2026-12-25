'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { showLinks } from '../services/links';
import { linkedThingAt, mayOpen } from '../services/publicAddress';
import logger from '../utils/logger';

const RETRY_MS = 3_000;

/** 'open' to anyone with the link, 'closed' (or not there), or 'unknown': no such link, or the server could not be asked. */
export type LinkState = 'open' | 'closed' | 'unknown';

/** Whether the page at this address may be opened by its link alone; undefined while that is being asked. */
export function useOpenByLink(isNeeded: boolean): LinkState | undefined {
  const path = usePathname();
  const thing = isNeeded ? linkedThingAt(path, window.location.search) : null;
  const key = thing && `${thing.tableId}/${thing.rowId ?? ''}`;
  const [answer, setAnswer] = useState<{ key: string; state: LinkState } | null>(null);

  useEffect(() => {
    if (!thing || !key) return;
    let isActive = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    showLinks([thing.tableId, thing.rowId ?? '']);
    const ask = () => {
      mayOpen(thing)
        .then((isOpen) => { if (isActive) setAnswer({ key, state: isOpen ? 'open' : 'closed' }); })
        .catch((error: unknown) => {
          logger.warn({ error: String(error), key }, 'could not ask whether the link is open to everyone; trying again');
          if (!isActive) return;
          setAnswer({ key, state: 'unknown' });
          retryTimer = setTimeout(ask, RETRY_MS);
        });
    };
    ask();
    return () => { isActive = false; clearTimeout(retryTimer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `thing`
  }, [key]);

  if (!thing) return 'unknown';
  return answer?.key === key ? answer.state : undefined;
}
