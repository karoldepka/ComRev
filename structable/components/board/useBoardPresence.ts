'use client';

import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { Collaborator, ExcalidrawImperativeAPI, SocketId } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { PresenceData, ServerEvent, SyncClient } from '../../services/syncClient';
import { BOARD_CLASS_ID } from '../../services/boards';
import { useSession } from '../../services/auth';
import { newId } from '../../utils/ids';
import logger from '../../utils/logger';

/** Pointer moves sent at most this often (others' cursors still glide: Excalidraw animates between them). */
const SEND_EVERY_MS = 80;
/** Sent again this often while nothing changes, so someone who opens the board later sees you. */
const HEARTBEAT_MS = 15_000;
/** Someone not heard from for this long has left (their page crashed or lost its connection). */
const GONE_AFTER_MS = 45_000;

const COLORS = ['#f97316', '#0ea5e9', '#a855f7', '#22c55e', '#e11d48', '#eab308', '#14b8a6', '#6366f1'];

function colorOf(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return COLORS[Math.abs(hash) % COLORS.length];
}

/** How others see this user: their name, else what is before the @ of their address, else Guest. */
function displayName(session: Session | null | undefined): string {
  const metadata = session?.user.user_metadata as Record<string, unknown> | undefined;
  const named = [metadata?.['full_name'], metadata?.['name']].find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return named?.trim() ?? session?.user.email?.split('@')[0] ?? 'Guest';
}

type Others = Map<string, { collaborator: Collaborator; heardAt: number }>;

/**
 * Figma's multiplayer cursors: where everyone's pointer is and what they selected, live, on this board only.
 * Presence is never stored or queued: offline, nobody sees you (and you see nobody), and nothing is lost by that.
 */
export function useBoardPresence(
  api: SyncClient,
  boardId: string,
  excalidrawRef: RefObject<ExcalidrawImperativeAPI | null>,
  /** Others' drafts: what they are drawing or moving right now, before it is stored. */
  onDrafts: (elements: ExcalidrawElement[]) => void,
) {
  const session = useSession();
  const sessionId = useMemo(() => newId(), []);
  const me = useRef<PresenceData>({ session_id: sessionId, table_id: BOARD_CLASS_ID, row_id: boardId, name: 'Guest', color: colorOf(sessionId), x: 0, y: 0, selected_ids: [], gone: false });
  const lastSentRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failingRef = useRef(false);
  /** This page's changes not sent as drafts yet (the latest of each element). */
  const draftsRef = useRef(new Map<string, ExcalidrawElement>());
  const onDraftsRef = useRef(onDrafts);
  useEffect(() => { onDraftsRef.current = onDrafts; }, [onDrafts]);

  const sendNow = useCallback(() => {
    timerRef.current = null;
    lastSentRef.current = Date.now();
    const drafts = [...draftsRef.current.values()];
    draftsRef.current.clear();
    api.sendPresence(drafts.length > 0 ? { ...me.current, elements_json: JSON.stringify(drafts) } : me.current).then(
      () => { failingRef.current = false; },
      (error: unknown) => {
        if (!failingRef.current) logger.info({ error: String(error), boardId }, 'board: presence not sent (offline?); others see you again once it is');
        failingRef.current = true;
      },
    );
  }, [api, boardId]);

  const send = useCallback(() => {
    if (timerRef.current) return;
    timerRef.current = setTimeout(sendNow, Math.max(0, SEND_EVERY_MS - (Date.now() - lastSentRef.current)));
  }, [sendNow]);

  useEffect(() => {
    me.current = { ...me.current, name: displayName(session) };
    send();
  }, [session, send]);

  // A heartbeat; "gone" when the page closes.
  useEffect(() => {
    const heartbeat = setInterval(() => { if (Date.now() - lastSentRef.current >= HEARTBEAT_MS) send(); }, HEARTBEAT_MS / 3);
    // Others drop a cursor whose heartbeat stops anyway, so a "gone" that does not get out is only noted.
    const leave = () => {
      void api.sendPresence({ ...me.current, gone: true })
        .catch((error: unknown) => logger.debug({ error: String(error) }, 'board presence: "gone" not sent'));
    };
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(heartbeat);
      window.removeEventListener('pagehide', leave);
      if (timerRef.current) clearTimeout(timerRef.current);
      leave();
    };
  }, [api, send]);

  // Others, as Excalidraw's collaborators.
  useEffect(() => {
    const others: Others = new Map();
    const show = () => {
      const excalidraw = excalidrawRef.current;
      if (!excalidraw) return;
      const collaborators = new Map([...others].map(([id, { collaborator }]) => [id as SocketId, collaborator]));
      excalidraw.updateScene({ collaborators });
    };
    const subscription = api.events$.subscribe((event: ServerEvent) => {
      if (!('presence' in event)) return;
      const presence = event.presence;
      if (presence.row_id !== boardId || presence.session_id === sessionId) return;
      if (presence.elements_json) {
        try {
          onDraftsRef.current(JSON.parse(presence.elements_json) as ExcalidrawElement[]);
        } catch (error) {
          logger.warn({ error: String(error), from: presence.session_id }, 'board: unreadable drafts from someone; their stored changes still show');
        }
      }
      if (presence.gone) {
        if (others.delete(presence.session_id)) show();
        return;
      }
      const isNew = !others.has(presence.session_id);
      others.set(presence.session_id, {
        heardAt: Date.now(),
        collaborator: {
          id: presence.user_id || presence.session_id,
          socketId: presence.session_id as SocketId,
          username: presence.name,
          color: { background: presence.color, stroke: presence.color },
          pointer: { x: presence.x, y: presence.y, tool: 'pointer' },
          selectedElementIds: Object.fromEntries(presence.selected_ids.map((id) => [id, true as const])),
        },
      });
      show();
      // Someone new does not know about this page yet: tell them at once rather than at the next heartbeat.
      if (isNew) send();
    });
    const sweep = setInterval(() => {
      const before = others.size;
      for (const [id, { heardAt }] of others) if (Date.now() - heardAt > GONE_AFTER_MS) others.delete(id);
      if (others.size !== before) show();
    }, GONE_AFTER_MS / 3);
    return () => {
      subscription.unsubscribe();
      clearInterval(sweep);
    };
  }, [api, boardId, excalidrawRef, send, sessionId]);

  const pointerMoved = useCallback((x: number, y: number) => {
    me.current = { ...me.current, x, y };
    send();
  }, [send]);

  const selectionChanged = useCallback((selectedIds: ReadonlySet<string>) => {
    const ids = [...selectedIds];
    if (ids.join(',') === me.current.selected_ids.join(',')) return;
    me.current = { ...me.current, selected_ids: ids };
    send();
  }, [send]);

  /** Changes drawn here, shown to the others at once (the stored change follows, a moment later). */
  const drafted = useCallback((elements: readonly ExcalidrawElement[]) => {
    for (const element of elements) draftsRef.current.set(element.id, element);
    send();
  }, [send]);

  return { pointerMoved, selectionChanged, drafted };
}
