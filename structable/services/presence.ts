/**
 * Who else is looking at the same thing right now (boards: their pointers; tables: their cursors), shared by both.
 * Presence is never stored or queued: offline, nobody sees you (and you see nobody), and nothing is lost by that.
 */
import type { Session } from '@supabase/supabase-js';

/** Sent again this often while nothing changes, so someone who opens the page later sees you. */
export const HEARTBEAT_MS = 15_000;
/** Someone not heard from for this long has left (their page crashed or lost its connection). */
export const GONE_AFTER_MS = 45_000;

const COLORS = ['#f97316', '#0ea5e9', '#a855f7', '#22c55e', '#e11d48', '#eab308', '#14b8a6', '#6366f1'];

/** A page's colour, the same for the same session. */
export function colorOf(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return COLORS[Math.abs(hash) % COLORS.length];
}

/** How others see this user: their name, else what is before the @ of their address, else Guest. */
export function displayName(session: Session | null | undefined): string {
  const metadata = session?.user.user_metadata as Record<string, unknown> | undefined;
  const named = [metadata?.['full_name'], metadata?.['name']].find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return named?.trim() ?? session?.user.email?.split('@')[0] ?? 'Guest';
}
