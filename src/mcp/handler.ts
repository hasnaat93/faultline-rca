import {
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isJsonContentType,
  isLegacyRequest,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import type { Caller } from '../contract/types';
import type { Store } from '../data/store';
import { buildServer } from './server';

/** Largest request body the endpoint reads, in bytes. Tool inputs are tiny; the public route is not a place for big bodies. */
export const MAX_BODY_BYTES = 16 * 1024;

/**
 * The `fetch(Request) => Response` handler: stateless, JSON responses only (no SSE), POST only
 * (GET and DELETE give 405 with `Allow: POST`), Origin checked against the host when present.
 *
 * `fetch` is what the public route mounts: its caller is always `public`, whatever headers the
 * request carries. `fetchAs` is the in-process door: the caller is a function argument, never read
 * from the request, so nothing on the network can claim the orchestrator or reviewer role.
 */
export interface McpFetchHandler {
  fetch(request: Request): Promise<Response>;
  /** In-process only (`connectInProcess` binds it). Same checks as `fetch`, with the given role allowlist. */
  fetchAs(caller: Caller, request: Request): Promise<Response>;
  close(): Promise<void>;
}

/** Wall-clock budget of one request, in milliseconds. The hosted route allows ten seconds in all. */
export const TIME_BUDGET_MS = 8000;

export interface HandlerOptions {
  /** Overrides `TIME_BUDGET_MS`; tests use a small value. */
  timeBudgetMs?: number;
}

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } as const;

function jsonError(status: number, code: number, message: string, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
    status,
    headers: { 'content-type': 'application/json', ...HEADERS, ...extra },
  });
}

/** The answer to every method but POST. Exported so the route can give it without loading the dataset. */
export function methodNotAllowed(): Response {
  return jsonError(405, -32000, 'Method not allowed. POST only; this endpoint is stateless.', { allow: 'POST' });
}

/** Browsers always send `Origin` on cross-origin POSTs and scripts cannot forge it. Absent is fine (CLI and server clients). Present must be the request's own host. */
export function originAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (origin === null) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false; // includes the literal "null" origin and an empty value
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  let host = request.headers.get('host');
  if (host === null || host === '') {
    try {
      host = new URL(request.url).host;
    } catch {
      return false;
    }
  }
  return parsed.host.toLowerCase() === host.toLowerCase();
}

/** The request body as text, or null when it is longer than `max` bytes (counted while reading, so a missing or false Content-Length does not help). */
async function readCapped(request: Request, max: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function createHandler(store: Store, options: HandlerOptions = {}): McpFetchHandler {
  const timeBudgetMs = options.timeBudgetMs ?? TIME_BUDGET_MS;
  // One strict modern handler per caller. Legacy (2025-era) requests, which the 2.6.0 client
  // speaks, are routed by hand to a stateless transport that answers JSON: the SDK's own legacy
  // leg answers with an event stream, which this endpoint must never do.
  const modern = new Map<Caller, McpHttpHandler>();
  const modernFor = (caller: Caller): McpHttpHandler => {
    let h = modern.get(caller);
    if (!h) {
      h = createMcpHandler(() => buildServer(store, caller), {
        legacy: 'reject',
        responseMode: 'json',
        maxRequestBodySize: MAX_BODY_BYTES,
      });
      modern.set(caller, h);
    }
    return h;
  };

  async function serveLegacy(caller: Caller, request: Request): Promise<Response> {
    const server = buildServer(store, caller);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_BODY_BYTES,
    });
    try {
      await server.connect(transport);
      return await transport.handleRequest(request);
    } finally {
      // Nothing is kept between requests. A failed close must not turn a good answer into an error.
      await server.close().catch(() => undefined);
    }
  }

  async function serve(caller: Caller, request: Request): Promise<Response> {
    // Method first: nothing else is looked at for GET, DELETE or anything but POST.
    if (request.method !== 'POST') {
      return methodNotAllowed();
    }
    if (!originAllowed(request)) return jsonError(403, -32000, 'Forbidden: Origin does not match the host');
    if (!isJsonContentType(request.headers.get('content-type'))) {
      return jsonError(415, -32000, 'Unsupported media type: send application/json');
    }
    const declared = Number(request.headers.get('content-length') ?? 0);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return jsonError(413, -32000, `Request body too large (limit ${MAX_BODY_BYTES} bytes)`);
    }
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const overBudget = new Promise<Response>((resolve) => {
      timer = setTimeout(() => resolve(jsonError(504, -32603, 'Time budget exceeded')), timeBudgetMs);
    });
    try {
      const work = (async (): Promise<Response> => {
        // One JSON-RPC message per request: a batch would run many tool calls under one rate-limit hit.
        const text = await readCapped(request, MAX_BODY_BYTES);
        if (text === null) return jsonError(413, -32000, `Request body too large (limit ${MAX_BODY_BYTES} bytes)`);
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined; // the transport answers a body that is not JSON
        }
        if (Array.isArray(parsed)) return jsonError(400, -32600, 'Batch requests are not supported: send one message per request');
        // The SDK's not-found message repeats the tool name. Only a short plain name is passed on, so no caller text is reflected.
        const called = (parsed as { method?: unknown; params?: { name?: unknown } } | undefined);
        if (called?.method === 'tools/call' && !(typeof called.params?.name === 'string' && /^[a-z_]{1,40}$/.test(called.params.name))) {
          return jsonError(400, -32602, 'Unknown tool');
        }
        const headers = new Headers(request.headers);
        headers.delete('content-length');
        const once = new Request(request.url, { method: 'POST', headers, body: text });
        const res = (await isLegacyRequest(once, undefined, { maxRequestBodySize: MAX_BODY_BYTES }))
          ? await serveLegacy(caller, once)
          : await modernFor(caller).fetch(once);
        const out = new Response(res.body, res);
        for (const [k, v] of Object.entries(HEADERS)) out.headers.set(k, v);
        return out;
      })();
      work.catch(() => undefined); // an answer that comes after the budget is dropped
      const res = await Promise.race([work, overBudget]);
      // Tool calls are synchronous, so a timer cannot cut one short: if the work itself overran, say so too.
      return Date.now() - started > timeBudgetMs && res.status !== 504 ? jsonError(504, -32603, 'Time budget exceeded') : res;
    } catch {
      return jsonError(500, -32603, 'Internal error');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    fetch: (request) => serve('public', request),
    fetchAs: (caller, request) => serve(caller, request),
    async close() {
      await Promise.all([...modern.values()].map((h) => h.close()));
    },
  };
}
