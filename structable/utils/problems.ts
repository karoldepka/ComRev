/**
 * What went wrong, sorted by what it means to the user:
 * - `connection`: expected now and then (no network, the server is slow or restarting). Nothing is wrong with the
 *   data and it passes by itself.
 * - `refused`: the server got it and said no (wrong data, no access, the item is gone).
 * - `unexpected`: everything else (a fault in the app or the server).
 */
export type ProblemKind = 'connection' | 'refused' | 'unexpected';
export type Problem = { kind: ProblemKind; reason: string };

/** The browser's own words for "no answer" (Chrome, Firefox, Safari), sync_core's, gRPC's and the databases'. */
const NO_ANSWER = /failed to fetch|networkerror|network error|network request failed|load failed|no answer (after|within)|timed? ?out|deadline ?exceeded|\bunavailable\b|connection (refused|reset|closed)|err_(internet|network|connection)/i;
const HTTP_STATUS = /\bHTTP (\d{3})\b|\(([45]\d{2})\)/;
/** Statuses of a server (or the proxy before it) that cannot answer now: the same request works later. */
const BUSY_STATUSES = new Set([408, 429, 502, 503, 504]);
/** gRPC statuses that are a definite no (sync_core writes errors out as 'status: PermissionDenied, message: "…"'). */
const GRPC_REFUSED = /^status: (InvalidArgument|NotFound|AlreadyExists|PermissionDenied|FailedPrecondition|OutOfRange|Unauthenticated)\b/;
/** The sign-in had run out: a new one is on its way. */
const SIGN_IN_RAN_OUT = /^status: Unauthenticated\b|\bHTTP 401\b|\(401\)/;
const REASON_MAX_CHARS = 240;

const textOf = (error: unknown): string => (error instanceof Error ? error.message : typeof error === 'string' ? error : String(error));

function statusOf(text: string): number | null {
  const match = HTTP_STATUS.exec(text);
  return match ? Number(match[1] ?? match[2]) : null;
}

function kindOf(text: string): ProblemKind {
  const status = statusOf(text);
  if (status !== null && BUSY_STATUSES.has(status)) return 'connection';
  if (status !== null && status >= 400 && status < 500) return 'refused';
  if (GRPC_REFUSED.test(text)) return 'refused';
  return NO_ANSWER.test(text) ? 'connection' : 'unexpected';
}

/** How a gRPC error is written out: 'status: Unknown, message: "…", details: …'. */
const GRPC_MESSAGE = /^status: .*?message: "((?:[^"\\]|\\.)*)"/s;

/** The server's own words, without the request and status before them or the JSON around them. */
function serverWords(text: string): string {
  const grpcMessage = GRPC_MESSAGE.exec(text)?.[1];
  if (grpcMessage) return grpcMessage.replace(/\\(.)/g, '$1');
  const detail = text.replace(/^.*?(\bHTTP \d{3}\b|\([45]\d{2}\)):?\s*/s, '').trim();
  try {
    const parsed = JSON.parse(detail) as { error?: unknown; message?: unknown };
    const words = parsed.error ?? parsed.message;
    if (typeof words === 'string' && words) return words;
  } catch {
    // Not JSON: shown as it is.
  }
  return detail || text;
}

const shortened = (text: string) => (text.length > REASON_MAX_CHARS ? `${text.slice(0, REASON_MAX_CHARS)}…` : text);

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** Whether asking again would get the same no. */
export function isFinalNo(error: unknown): boolean {
  const text = textOf(error);
  return kindOf(text) === 'refused' && !SIGN_IN_RAN_OUT.test(text);
}

export function problemOf(error: unknown): Problem {
  const text = textOf(error);
  const kind = kindOf(text);
  if (kind === 'connection') return { kind, reason: isOffline() ? 'This device is offline.' : 'The server does not answer right now.' };
  return { kind, reason: shortened(serverWords(text)) };
}
