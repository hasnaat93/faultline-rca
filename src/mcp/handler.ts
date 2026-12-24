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

export function createHandler(store: Store): McpFetchHandler {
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
    try {
      const res = (await isLegacyRequest(request, undefined, { maxRequestBodySize: MAX_BODY_BYTES }))
        ? await serveLegacy(caller, request)
        : await modernFor(caller).fetch(request);
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(HEADERS)) out.headers.set(k, v);
      return out;
    } catch {
      return jsonError(500, -32603, 'Internal error');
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
