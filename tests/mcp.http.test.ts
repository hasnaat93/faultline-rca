import { afterAll, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { EVIDENCE_TOOLS, EVIDENCE_TOOL_NAMES, inputJsonSchema } from '@/contract/registry';
import { getStore } from '@/data/load';
import { connectInProcess, type InProcessClient } from '@/mcp/client';
import { createHandler, MAX_BODY_BYTES } from '@/mcp/handler';
import { buildServer } from '@/mcp/server';

const store = getStore();
const handler = createHandler(store);
const URL_ = 'http://localhost/api/mcp';
const ACCEPT = 'application/json, text/event-stream';

const opened: InProcessClient[] = [];
async function connect(caller?: 'orchestrator' | 'reviewer' | 'public'): Promise<InProcessClient> {
  const c = await connectInProcess(store, { caller, handler });
  opened.push(c);
  return c;
}
afterAll(async () => {
  await Promise.all(opened.map((c) => c.close()));
  await handler.close();
});

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(URL_, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: ACCEPT, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** A raw MCP client that uses the public door (`handler.fetch`), the way an external client would. */
async function publicClient(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(URL_), { fetch: (u, i) => handler.fetch(new Request(u, i)) });
  const client = new Client({ name: 'external', version: '0.0.1' }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

const textOf = (r: { content?: Array<{ type: string; text?: string }> }): string => (r.content ?? []).map((c) => c.text ?? '').join('');

describe('AC6: tool list', () => {
  it('a real client lists exactly the nine evidence tools, read-only, with strict schemas', async () => {
    const client = await publicClient();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...EVIDENCE_TOOL_NAMES].sort());
      expect(tools).toHaveLength(9);
      for (const t of tools) {
        expect(t.annotations?.readOnlyHint, t.name).toBe(true);
        expect(t.annotations?.idempotentHint, t.name).toBe(true);
        expect(t.annotations?.openWorldHint, t.name).toBe(false);
        expect(t.inputSchema.type, t.name).toBe('object');
        expect((t.inputSchema as Record<string, unknown>).additionalProperties, t.name).toBe(false);
        const def = EVIDENCE_TOOLS.find((d) => d.name === t.name);
        expect(t.description, t.name).toBe(def?.description);
        // Same schema as the registry: the property names and required list agree with the Zod schema's own JSON Schema.
        const own = inputJsonSchema(def!) as { properties?: Record<string, unknown>; required?: string[] };
        expect(Object.keys((t.inputSchema as { properties?: object }).properties ?? {}).sort(), t.name).toEqual(Object.keys(own.properties ?? {}).sort());
        expect([...(((t.inputSchema as { required?: string[] }).required) ?? [])].sort(), t.name).toEqual([...(own.required ?? [])].sort());
      }
      expect(tools.some((t) => t.name === 'submit_rca' || t.name === 'submit_review')).toBe(false);
    } finally {
      await client.close();
    }
  });

  it('every role sees the same nine tools; the in-process client maps them for the model', async () => {
    for (const caller of ['public', 'orchestrator', 'reviewer'] as const) {
      const c = await connect(caller);
      const specs = await c.listTools();
      expect(specs.map((s) => s.name), caller).toEqual(expect.arrayContaining([...EVIDENCE_TOOL_NAMES]));
      expect(specs).toHaveLength(9);
      for (const s of specs) {
        expect(typeof s.description).toBe('string');
        expect(s.inputJsonSchema.additionalProperties).toBe(false);
      }
    }
  });

  it('the required fields of the schema served over MCP match the registry schema', async () => {
    const c = await connect('public');
    const specs = await c.listTools();
    const sl = specs.find((s) => s.name === 'search_logs');
    expect([...((sl?.inputJsonSchema.required as string[]) ?? [])].sort()).toEqual(['from', 'to']);
  });
});

describe('AC6: calling every tool through the transport', () => {
  it('calls each of the nine tools with real input and gets a JSON body that is not an error', async () => {
    const c = await connect('orchestrator');
    const call = async (name: string, args: unknown) => {
      const out = await c.callTool(name, args);
      expect(out.isError, `${name}: ${out.text.slice(0, 200)}`).toBe(false);
      return JSON.parse(out.text) as Record<string, any>;
    };

    const src = await call('list_sources', {});
    expect(src.series.length).toBeGreaterThan(0);
    expect(src.tables.length).toBeGreaterThan(0);

    const logs = await call('search_logs', { from: '2026-03-14T06:00:00Z', to: '2026-03-14T08:00:00Z', level_min: 'WARN', limit: 5 });
    expect(logs.items.length).toBeGreaterThan(0);
    expect(logs.untrusted).toBe(true);
    const logId = logs.items[0].id as string;

    const ctx = await call('get_log_context', { id: logId, before: 1, after: 1 });
    expect(ctx.items.some((i: { id: string }) => i.id === logId)).toBe(true);

    const metric = await call('get_metric', { series: 'slots_offered_z3', from: '2026-03-14T06:00:00Z', to: '2026-03-14T08:50:00Z', step: '15m' });
    expect(metric.points.length).toBeGreaterThan(0);
    expect(metric.citable.length).toBeGreaterThan(0);

    const changes = await call('list_changes', { from: '2026-03-14T00:00:00Z', to: '2026-03-15T00:00:00Z' });
    expect(Array.isArray(changes.items)).toBe(true);

    const rows = await call('query_rows', { table: src.tables[0].table, columns: [src.tables[0].columns[0]], limit: 2 });
    expect(rows.rows.length).toBe(2);
    expect(typeof rows.note).toBe('string');

    const docs = await call('search_docs', { query: 'capacity profile', limit: 2 });
    expect(docs.items.length).toBeGreaterThan(0);

    const ev = await call('get_evidence', { id: logId });
    expect(ev.id ?? ev.item?.id ?? JSON.stringify(ev)).toContain(logId);

    const claim = await call('check_claim', { label: 'likely', citations: [{ evidence_id: logId, quote: logs.items[0].text.slice(0, 30) }] });
    expect(JSON.stringify(claim)).toContain(logId);
  });

  it('the text of a successful call is exactly the executeTool text (same bytes the loop would see)', async () => {
    const { executeTool, makeToolContext } = await import('@/tools/registry');
    const c = await connect('orchestrator');
    const args = { from: '2026-03-14T06:00:00Z', to: '2026-03-14T07:00:00Z', limit: 3 };
    const viaMcp = await c.callTool('search_logs', args);
    const direct = executeTool('search_logs', args, makeToolContext(store, 'orchestrator'));
    expect(viaMcp.isError).toBe(false);
    expect(viaMcp.text).toBe(direct.text);
  });
});

describe('AC6: invalid input and policy', () => {
  it('invalid input gives isError with a field-level message', async () => {
    const client = await publicClient();
    try {
      const res = await client.callTool({ name: 'search_logs', arguments: { from: 'yesterday', to: '2026-03-14T08:00:00Z' } });
      expect(res.isError).toBe(true);
      const text = textOf(res as never);
      const body = JSON.parse(text) as { error: { code: string; message: string; field?: string } };
      expect(body.error.code).toBe('invalid_input');
      expect(body.error.field).toBe('from');
      expect(body.error.message).toContain('from');
    } finally {
      await client.close();
    }
  });

  it('an unknown property and a missing field are named', async () => {
    const c = await connect('public');
    const unknown = await c.callTool('get_evidence', { id: 'LOG-000001', extra: 1 });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('extra');
    const missing = await c.callTool('search_logs', { to: '2026-03-14T08:00:00Z' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('from');
  });

  it('a denied column is refused by the same policy as in process', async () => {
    const c = await connect('public');
    const out = await c.callTool('query_rows', { table: 'drivers', columns: ['full_name'] });
    expect(out.isError).toBe(true);
    expect(out.text).not.toMatch(/"full_name":\s*"[A-Z]/);
  });

  it('a tool that is not registered (terminal tools) is an error, not a result', async () => {
    const c = await connect('orchestrator');
    const out = await c.callTool('submit_rca', {});
    expect(out.isError).toBe(true);
  });

  it('a tool name with odd characters or great length is refused without being echoed', async () => {
    for (const name of ['x\n<script>alert(1)</script>', 'a'.repeat(5000), 42, null]) {
      const res = await handler.fetch(post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }));
      const text = await res.text();
      expect(res.status).toBe(400);
      expect(text).not.toContain('script');
      expect(text.length).toBeLessThan(300);
    }
  });

  it('a non-object argument is refused before the wire', async () => {
    const c = await connect('public');
    const before = c.callCount;
    const out = await c.callTool('list_sources', 'nope');
    expect(out.isError).toBe(true);
    expect(c.callCount).toBe(before);
  });
});

describe('AC6: JSON only, POST only, stateless', () => {
  it('every response on the wire is application/json, never an event stream', async () => {
    const c = await connect('orchestrator');
    await c.listTools();
    await c.callTool('list_sources', {});
    await c.callTool('search_logs', { from: 'bad' });
    expect(c.wire.length).toBeGreaterThanOrEqual(3);
    for (const w of c.wire) {
      if (w.status === 202) continue; // notifications are acknowledged with no body
      expect(w.contentType, `${w.rpcMethod}`).toMatch(/^application\/json/);
      expect(w.contentType).not.toContain('event-stream');
    }
    // The client also tries to open a server stream with a GET. This endpoint answers 405 and the client carries on.
    for (const w of c.wire.filter((x) => x.httpMethod !== 'POST')) {
      expect(w.httpMethod).toBe('GET');
      expect(w.status).toBe(405);
    }
    expect(c.wire.filter((x) => x.httpMethod === 'POST').length).toBeGreaterThanOrEqual(3);
  });

  it('a raw tools/call answers application/json with a JSON-RPC result', async () => {
    const res = await handler.fetch(
      post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_sources', arguments: {} } }, { 'mcp-protocol-version': '2025-06-18' }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(res.headers.get('mcp-session-id')).toBeNull();
    const body = (await res.json()) as { id: number; result: { content: unknown[] } };
    expect(body.id).toBe(7);
    expect(body.result.content.length).toBe(1);
  });

  it('a request asking only for an event stream still gets no event stream', async () => {
    const res = await handler.fetch(
      post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { accept: 'text/event-stream, application/json' }),
    );
    expect(res.headers.get('content-type') ?? '').not.toContain('event-stream');
  });

  it('GET and DELETE give 405 with Allow: POST, before anything else', async () => {
    for (const method of ['GET', 'DELETE']) {
      // A foreign Origin on a GET still gets 405 (method is checked first).
      const res = await handler.fetch(new Request(URL_, { method, headers: { origin: 'https://evil.example', accept: ACCEPT } }));
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow'), method).toBe('POST');
      expect(res.headers.get('content-type'), method).toMatch(/^application\/json/);
    }
    for (const method of ['PUT', 'PATCH']) {
      const res = await handler.fetch(new Request(URL_, { method, body: '{}' }));
      expect(res.status, method).toBe(405);
    }
  });

  it('stateless: two clients, no session header in any response, and each works alone', async () => {
    const a = await connect('public');
    const b = await connect('public');
    const ra = await a.callTool('list_sources', {});
    const rb = await b.callTool('list_sources', {});
    expect(ra.isError).toBe(false);
    expect(rb.text).toBe(ra.text);
    const raw = await handler.fetch(post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    expect(raw.headers.get('mcp-session-id')).toBeNull();
    // A call with no handshake and a made-up session id is served the same.
    const noHandshake = await handler.fetch(
      post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_sources', arguments: {} } }, { 'mcp-session-id': 'made-up' }),
    );
    expect(noHandshake.status).toBe(200);
  });

  it('closing one client does not affect another', async () => {
    const a = await connectInProcess(store, { handler });
    const b = await connect('public');
    await a.close();
    expect((await b.callTool('list_sources', {})).isError).toBe(false);
  });
});

describe('AC6: Origin and body size', () => {
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

  it('a foreign Origin is refused with 403 and nothing runs', async () => {
    const res = await handler.fetch(post(rpc, { origin: 'https://evil.example' }));
    expect(res.status).toBe(403);
  });

  it('the literal null origin, an unparsable one and a non-http one are refused', async () => {
    for (const origin of ['null', 'not a url', 'chrome-extension://abc']) {
      expect((await handler.fetch(post(rpc, { origin }))).status, origin).toBe(403);
    }
  });

  it('an Origin whose hostname matches but port or scheme-less host differs is refused', async () => {
    expect((await handler.fetch(post(rpc, { origin: 'http://localhost:3000' }))).status).toBe(403);
    expect((await handler.fetch(post(rpc, { origin: 'http://localhost.evil.example' }))).status).toBe(403);
  });

  it('the same host is allowed, using the Host header the way a deployment sends it', async () => {
    const same = await handler.fetch(
      new Request('https://faultline.example/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: ACCEPT, origin: 'https://faultline.example', host: 'faultline.example' },
        body: JSON.stringify(rpc),
      }),
    );
    expect(same.status).toBe(200);
    const other = await handler.fetch(
      new Request('https://faultline.example/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: ACCEPT, origin: 'https://evil.example', host: 'faultline.example' },
        body: JSON.stringify(rpc),
      }),
    );
    expect(other.status).toBe(403);
  });

  it('no Origin header (a CLI or server client) is allowed', async () => {
    expect((await handler.fetch(post(rpc))).status).toBe(200);
  });

  it('a body over the limit is refused with 413, declared or streamed', async () => {
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_docs', arguments: { query: 'x'.repeat(MAX_BODY_BYTES + 10) } } });
    const declared = await handler.fetch(post(big, { 'content-length': String(big.length) }));
    expect(declared.status).toBe(413);
    const streamed = await handler.fetch(post(big));
    expect(streamed.status).toBe(413);
  });

  it('the wrong content type is 415', async () => {
    const res = await handler.fetch(new Request(URL_, { method: 'POST', headers: { 'content-type': 'text/plain', accept: ACCEPT }, body: JSON.stringify(rpc) }));
    expect(res.status).toBe(415);
  });

  it('a body that is not JSON-RPC never gives a 5xx', async () => {
    const res = await handler.fetch(post('{ not json'));
    expect(res.status).toBeLessThan(500);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe('role allowlist reaches the server', () => {
  it('the role is an argument of fetchAs: nothing in a request can claim it', async () => {
    // A header that a naive design might read does nothing on the public door.
    const res = await handler.fetch(
      post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_sources', arguments: {} } }, { 'x-faultline-caller': 'orchestrator' }),
    );
    expect(res.status).toBe(200);
  });

  it('the server runs the role guard itself: an unknown caller is refused on every tool', async () => {
    const c = await connect('nobody' as never);
    const out = await c.callTool('list_sources', {});
    expect(out.isError).toBe(true);
    expect(out.text).toContain('policy_denied');
  });

  it('buildServer registers the same nine tools for every caller, and for no terminal tool', () => {
    for (const caller of ['public', 'orchestrator', 'reviewer'] as const) {
      const server = buildServer(store, caller) as unknown as { _registeredTools: Record<string, unknown> };
      expect(Object.keys(server._registeredTools).sort(), caller).toEqual([...EVIDENCE_TOOL_NAMES].sort());
    }
  });

  it('callCount counts tools/call round trips only', async () => {
    const c = await connect('reviewer');
    await c.listTools();
    expect(c.callCount).toBe(0);
    await c.callTool('list_sources', {});
    await c.callTool('list_sources', {});
    expect(c.callCount).toBe(2);
    expect(c.wire.filter((w) => w.rpcMethod === 'tools/call')).toHaveLength(2);
  });
});

describe('the Next route module', () => {
  it('exports POST, GET and DELETE, node runtime, 10 second limit; GET and DELETE are 405 with Allow: POST', async () => {
    const route = await import('@/app/api/mcp/route');
    expect(route.runtime).toBe('nodejs');
    expect(route.maxDuration).toBe(10);
    for (const fn of [route.GET, route.DELETE]) {
      const res = await fn();
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    }
    expect(Object.keys(route).filter((k) => /^(PUT|PATCH|HEAD|OPTIONS)$/.test(k))).toEqual([]);
  });

  it('POST serves a tool call from the real dataset, as the public role, JSON only', async () => {
    const route = await import('@/app/api/mcp/route');
    const res = await route.POST(
      post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_sources', arguments: {} } }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(body.result.content[0]!.text).series.length).toBeGreaterThan(0);
    const foreign = await route.POST(post({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { origin: 'https://evil.example' }));
    expect(foreign.status).toBe(403);
  });
});

describe('the 2026-07-28 request era (modern leg of the handler)', () => {
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': { name: 'modern-test', version: '1' },
  };
  const modern = (method: string, params: Record<string, unknown>, extra: Record<string, string> = {}) =>
    post(
      { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } },
      { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}), ...extra },
    );

  it('lists the same nine read-only tools as application/json', async () => {
    const res = await handler.fetch(modern('tools/list', {}));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    const body = (await res.json()) as { result: { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> } };
    expect(body.result.tools.map((t) => t.name).sort()).toEqual([...EVIDENCE_TOOL_NAMES].sort());
    expect(body.result.tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
  });

  it('calls a tool and returns the field-level error body for bad input', async () => {
    const ok = await handler.fetch(modern('tools/call', { name: 'list_sources', arguments: {} }));
    expect(ok.headers.get('content-type')).toMatch(/^application\/json/);
    const bad = await handler.fetch(modern('tools/call', { name: 'search_logs', arguments: { from: 'x' } }));
    const body = (await bad.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(body.result.isError).toBe(true);
    expect(JSON.parse(body.result.content[0]!.text).error.field).toBe('from');
  });

  it('a foreign Origin is refused on this leg too', async () => {
    expect((await handler.fetch(modern('tools/list', {}, { origin: 'https://evil.example' }))).status).toBe(403);
  });
});

describe('one message per request and a time budget', () => {
  const call = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'list_sources', arguments: {} } });

  it('a JSON-RPC batch is refused with 400 and runs no tool, on both doors', async () => {
    const calling = new Proxy(store, {
      get(target, prop, receiver) {
        if (prop === 'info') return () => { infoCalls++; return target.info(); };
        return Reflect.get(target, prop, receiver);
      },
    });
    let infoCalls = 0;
    const h = createHandler(calling);
    try {
      const batch = [call(1), call(2), call(3)];
      for (const res of [await h.fetch(post(batch)), await h.fetchAs('orchestrator', post(batch)), await h.fetch(post([]))]) {
        expect(res.status).toBe(400);
        const body = (await res.json()) as { error: { code: number; message: string } };
        expect(body.error.code).toBe(-32600);
        expect(body.error.message).toMatch(/batch/i);
      }
      expect(infoCalls).toBe(0);
      // A single message still works through the same handler.
      expect((await h.fetch(post(call(4)))).status).toBe(200);
      expect(infoCalls).toBe(1);
    } finally {
      await h.close();
    }
  });

  it('counts the body while reading it, with no Content-Length, before the batch check', async () => {
    const huge = new Request(URL_, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: ACCEPT },
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`[${' '.repeat(MAX_BODY_BYTES + 1)}]`));
          c.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect(huge.headers.get('content-length')).toBeNull();
    expect((await handler.fetch(huge)).status).toBe(413);
  });

  it('a request that runs past the time budget gets 504, not the late answer', async () => {
    const slow = new Proxy(store, {
      get(target, prop, receiver) {
        if (prop === 'info') {
          return () => {
            const end = Date.now() + 60;
            while (Date.now() < end); // a tool that holds the thread
            return target.info();
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const h = createHandler(slow, { timeBudgetMs: 20 });
    try {
      const res = await h.fetch(post(call(1)));
      expect(res.status).toBe(504);
      expect(((await res.json()) as { error: { message: string } }).error.message).toBe('Time budget exceeded');
    } finally {
      await h.close();
    }
    const fast = createHandler(store, { timeBudgetMs: 5000 });
    try {
      expect((await fast.fetch(post(call(2)))).status).toBe(200);
    } finally {
      await fast.close();
    }
  });
});
