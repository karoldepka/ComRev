'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PresenceData, ServerEvent, SyncClient } from '../../services/syncClient';
import { useSession } from '../../services/auth';
import { GONE_AFTER_MS, HEARTBEAT_MS, colorOf, displayName } from '../../services/presence';
import { newId } from '../../utils/ids';
import logger from '../../utils/logger';
import { cellIdsToSend, cellsReceived, type CellAt, type TableCursor } from './tablePresence';

/** Cursor moves sent at most this often (arrow keys held down send a few a second, not dozens). */
const SEND_EVERY_MS = 150;

/**
 * Where everyone else's cursor is in this table, live (and they see yours): sent as presence on the cursor's node
 * (so only those who may see that node see it), never stored. No cursor here: others stop showing yours.
 */
export function useTablePresence(api: SyncClient | null, tableId: string, cursor: CellAt | null, selected: CellAt[]): TableCursor[] {
  const session = useSession();
  const sessionId = useMemo(() => newId(), []);
  const [others, setOthers] = useState<TableCursor[]>([]);
  const cellIds = useMemo(() => cellIdsToSend(cursor, selected), [cursor, selected]);
  const meRef = useRef<PresenceData | null>(null);
  const lastSentRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failingRef = useRef(false);

  const sendNow = useRef(() => {});
  sendNow.current = () => {
    timerRef.current = null;
    const me = meRef.current;
    if (!api || !me) return;
    lastSentRef.current = Date.now();
    api.sendPresence(me).then(
      () => { failingRef.current = false; },
      (error: unknown) => {
        if (!failingRef.current) logger.info({ error: String(error), tableId }, 'table presence: not sent (offline?); others see your cursor again once it is');
        failingRef.current = true;
      },
    );
  };
  const send = () => {
    if (timerRef.current) return;
    timerRef.current = setTimeout(() => sendNow.current(), Math.max(0, SEND_EVERY_MS - (Date.now() - lastSentRef.current)));
  };

  // This page's cursor: sent when it moves; "gone" when there is none (others drop it at once).
  const cursorRowId = cursor?.rowId ?? '';
  useEffect(() => {
    const previous = meRef.current;
    if (!cursorRowId) {
      if (previous && !previous.gone) {
        meRef.current = { ...previous, gone: true, selected_ids: [] };
        send();
      }
      return;
    }
    meRef.current = {
      session_id: sessionId, table_id: tableId, row_id: cursorRowId, name: displayName(session), color: colorOf(sessionId),
      x: 0, y: 0, selected_ids: cellIds, gone: false,
    };
    send();
  }, [cellIds, cursorRowId, tableId, session, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A heartbeat while here; "gone" when the page closes or the table changes.
  useEffect(() => {
    const heartbeat = setInterval(() => {
      if (meRef.current && !meRef.current.gone && Date.now() - lastSentRef.current >= HEARTBEAT_MS) send();
    }, HEARTBEAT_MS / 3);
    const leave = () => {
      const me = meRef.current;
      if (!api || !me || me.gone) return;
      void api.sendPresence({ ...me, gone: true, selected_ids: [] })
        .catch((error: unknown) => logger.debug({ error: String(error) }, 'table presence: "gone" not sent'));
    };
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(heartbeat);
      window.removeEventListener('pagehide', leave);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      leave();
      meRef.current = null;
    };
  }, [api, tableId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Others in this table.
  useEffect(() => {
    if (!api) return;
    const heard = new Map<string, { cursor: TableCursor; heardAt: number }>();
    const show = () => setOthers([...heard.values()].map(({ cursor: other }) => other));
    const subscription = api.events$.subscribe((event: ServerEvent) => {
      if (!('presence' in event)) return;
      const presence = event.presence;
      if (presence.table_id !== tableId || presence.session_id === sessionId) return;
      const cells = presence.gone ? [] : cellsReceived(presence.selected_ids);
      if (cells.length === 0) {
        if (heard.delete(presence.session_id)) show();
        return;
      }
      const isNew = !heard.has(presence.session_id);
      heard.set(presence.session_id, {
        heardAt: Date.now(),
        cursor: { sessionId: presence.session_id, name: presence.name, color: presence.color, cursor: cells[0], cells },
      });
      show();
      // Someone new does not know about this page yet: tell them at once rather than at the next heartbeat.
      if (isNew && meRef.current && !meRef.current.gone) send();
    });
    const sweep = setInterval(() => {
      const before = heard.size;
      for (const [id, { heardAt }] of heard) if (Date.now() - heardAt > GONE_AFTER_MS) heard.delete(id);
      if (heard.size !== before) show();
    }, GONE_AFTER_MS / 3);
    return () => {
      subscription.unsubscribe();
      clearInterval(sweep);
      setOthers([]);
    };
  }, [api, tableId, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  return others;
}
