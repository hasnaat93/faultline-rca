import type { ApiError } from '@/app/api-types';

/**
 * JSON and error helpers shared by the hosted routes. Every error body is an `ApiError` with a
 * fixed, generic message: no stack, no file path, no echo of what the caller sent. Tool errors
 * are different: they are results of a tool call, and some say what was wrong with an input by
 * repeating a short piece of it (an id or a column name, control characters removed, cut to at
 * most 80 characters). They are JSON with `nosniff`, never HTML.
 */
export const MAX_BODY_BYTES = 16 * 1024;

/** `Cache-Control` of a GET replay of an unmodified run. Nothing else in the API is cached. */
export const REPLAY_CACHE_CONTROL = 'public, s-maxage=3600, stale-while-revalidate=86400';
const NO_STORE = 'no-store';

type ErrorCode = ApiError['error']['code'];

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': NO_STORE, ...headers },
  });
}

/** An `ApiError` response. `message` must be a fixed string written in this repo, never caller input. */
export function apiError(
  status: number,
  code: ErrorCode,
  message: string,
  extra: { retryAfterS?: number; headers?: Record<string, string> } = {},
): Response {
  const error: ApiError['error'] = { code, message };
  const headers: Record<string, string> = { ...extra.headers };
  if (extra.retryAfterS !== undefined) {
    error.retry_after_s = extra.retryAfterS;
    headers['retry-after'] = String(extra.retryAfterS);
  }
  return json({ error } satisfies ApiError, status, headers);
}

export const internalError = (): Response => apiError(500, 'internal', 'Internal error');
export const rateLimited = (retryAfterS: number): Response =>
  apiError(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfterS });
export const tooLarge = (): Response => apiError(413, 'too_large', `Request body is larger than ${MAX_BODY_BYTES / 1024} KB`);
export const badRequest = (message: string): Response => apiError(400, 'bad_request', message);
export const notFound = (message: string): Response => apiError(404, 'not_found', message);

/** A handler for methods a route does not serve. Next would answer 405 with an empty body; this one uses the `ApiError` shape. */
export function methodNotAllowed(allow: string): () => Response {
  return () => apiError(405, 'method_not_allowed', 'Method not allowed', { headers: { allow } });
}

/** Cuts and cleans a string before it goes into an error message (control characters, length). */
export function clip(s: string, max = 120): string {
  const clean = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

export type BodyResult =
  | { ok: true; empty: boolean; value: unknown }
  | { ok: false; reason: 'too_large' | 'invalid_json' };

/**
 * Reads a JSON body of at most `max` bytes. The bytes are counted while the stream is read, so a
 * missing or false `Content-Length` does not help the caller; a truthful `Content-Length` over the
 * limit is refused before anything is read. An empty body is `{ ok: true, empty: true }`.
 */
export async function readJsonBody(request: Request, max = MAX_BODY_BYTES): Promise<BodyResult> {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > max) return { ok: false, reason: 'too_large' };

  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, reason: 'too_large' };
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, reason: 'invalid_json' };
    }
  }
  if (total === 0) return { ok: true, empty: true, value: undefined };

  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, empty: false, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
}

/** The response for a body that could not be read. */
export function bodyFailure(reason: 'too_large' | 'invalid_json'): Response {
  return reason === 'too_large' ? tooLarge() : badRequest('Request body is not valid JSON');
}

/**
 * A `ReplayError` from the replay service is a caller mistake (the routes check the same things
 * first, so this is a second guard). Matched by name so the routes need not import the service.
 * Anything else, including an error with no known code, is a generic 500.
 */
export function replayFailure(e: unknown): Response {
  const code = e instanceof Error && e.name === 'ReplayError' ? (e as Error & { code?: unknown }).code : undefined;
  if (code === 'unknown_run') return notFound('No such run');
  if (code === 'too_many_drops') return badRequest('Too many dropped ids');
  if (code === 'bad_drop_id') return badRequest('A dropped id is not valid');
  return internalError();
}
