import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { ToolSpecForModel } from '../contract/registry';
import type { Caller } from '../contract/types';
import type { Store } from '../data/store';
import { createHandler, type McpFetchHandler } from './handler';

/** What the loop sees of the evidence tools. Over MCP, in process. */
export interface EvidenceCallOutcome {
  isError: boolean;
  /** The tool body as JSON text (`JSON.stringify(body)`), or the error body. */
  text: string;
}

export interface EvidenceClient {
  listTools(): Promise<ToolSpecForModel[]>;
  callTool(name: string, args: unknown): Promise<EvidenceCallOutcome>;
  /** Number of `callTool` round trips made through the transport (the AC7 call counter). */
  readonly callCount: number;
  close(): Promise<void>;
}

/** The in-process client plus what tests need to look at the wire. */
export interface InProcessClient extends EvidenceClient {
  /** Every HTTP exchange the transport made, in order: method, JSON-RPC method (if any) and response content type. */
  readonly wire: ReadonlyArray<{ httpMethod: string; rpcMethod?: string; status: number; contentType: string | null }>;
}

export interface ConnectOptions {
  /** The role allowlist the server enforces for this client. Default `public`. */
  caller?: Caller;
  /** Use an existing handler (tests share one between clients). Default: a new one over the store. */
  handler?: McpFetchHandler;
}

function rpcMethodOf(body: unknown): string | undefined {
  if (typeof body !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const m = (first as { method?: unknown } | null)?.method;
    return typeof m === 'string' ? m : undefined;
  } catch {
    return undefined;
  }
}

function failure(code: 'invalid_input' | 'policy_denied' | 'internal', message: string): EvidenceCallOutcome {
  return { isError: true, text: JSON.stringify({ error: { code, message } }) };
}

/**
 * A real MCP `Client` with `StreamableHTTPClientTransport({ fetch })` against the real handler,
 * in process: every call is a POST that goes through the same code as the public route.
 *
 * The role reaches the server as an argument of the handler's `fetchAs`, closed over by this
 * client's `fetch`. It is not a header, so no HTTP caller can claim it; `handler.fetch` (the
 * public door) is always `public`. A tool outside the role's allowlist is refused server side too.
 */
export async function connectInProcess(store: Store, opts: ConnectOptions = {}): Promise<InProcessClient> {
  const caller: Caller = opts.caller ?? 'public';
  const handler = opts.handler ?? createHandler(store);
  const ownsHandler = opts.handler === undefined;
  const wire: Array<{ httpMethod: string; rpcMethod?: string; status: number; contentType: string | null }> = [];
  let toolCalls = 0;

  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
    fetch: async (url, init) => {
      const rpcMethod = rpcMethodOf(init?.body);
      if (rpcMethod === 'tools/call') toolCalls += 1;
      const res = await handler.fetchAs(caller, new Request(url, init));
      wire.push({ httpMethod: init?.method ?? 'GET', ...(rpcMethod ? { rpcMethod } : {}), status: res.status, contentType: res.headers.get('content-type') });
      return res;
    },
  });
  const client = new Client({ name: `faultline-${caller}`, version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);

  let closed = false;
  return {
    get callCount() {
      return toolCalls;
    },
    get wire() {
      return wire;
    },
    async listTools(): Promise<ToolSpecForModel[]> {
      const { tools } = await client.listTools();
      return tools.map((t) => ({ name: t.name, description: t.description ?? '', inputJsonSchema: t.inputSchema as Record<string, unknown> }));
    },
    async callTool(name: string, args: unknown): Promise<EvidenceCallOutcome> {
      // MCP arguments are an object. Anything else is refused here, with the same error shape the tools use.
      if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) {
        return failure('invalid_input', 'Tool input must be a JSON object');
      }
      try {
        const res = await client.callTool({ name, arguments: (args ?? {}) as Record<string, unknown> });
        const text = (res.content ?? [])
          .map((c) => (c.type === 'text' ? c.text : ''))
          .join('');
        return { isError: res.isError === true, text };
      } catch (e) {
        // A protocol level refusal (unknown tool, a request the server never ran). Never leaks a stack.
        const message = e instanceof Error ? e.message.slice(0, 200) : 'Tool call failed';
        return failure(/not found|unknown/i.test(message) ? 'policy_denied' : 'internal', message);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await client.close().catch(() => undefined);
      if (ownsHandler) await handler.close().catch(() => undefined);
    },
  };
}
