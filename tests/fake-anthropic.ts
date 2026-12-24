import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local HTTP server that stands in for the Messages API in driver contract tests. It records
 * every request and answers from a queue of scripted replies. It is not the real service: it
 * proves the driver sends the shape the reference documents and handles the documented failures.
 */
export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  /** Parsed JSON body (undefined when the body was not JSON). */
  body: any;
  rawBody: string;
}

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  /** Serialised as JSON with `content-type: application/json`. */
  json?: unknown;
  /** Sent as is, with `contentType` (default text/plain). */
  raw?: string;
  contentType?: string;
}

export type ReplyOrFn = Reply | ((req: RecordedRequest) => Reply);

export interface FakeAnthropic {
  /** Base URL to give the SDK as `baseURL`. */
  url: string;
  requests: RecordedRequest[];
  /** Queue replies, used in order, one per request. */
  enqueue(...replies: ReplyOrFn[]): void;
  /** Forget recorded requests and any unused scripted replies. */
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeAnthropic(): Promise<FakeAnthropic> {
  const requests: RecordedRequest[] = [];
  const queue: ReplyOrFn[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = undefined;
      }
      const rec: RecordedRequest = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body, rawBody };
      requests.push(rec);
      const next = queue.shift();
      const reply: Reply =
        next === undefined
          ? { status: 500, json: { type: 'error', error: { type: 'api_error', message: 'fake server: no scripted reply left' } } }
          : typeof next === 'function'
            ? next(rec)
            : next;
      const headers: Record<string, string> = { ...(reply.headers ?? {}) };
      let payload = '';
      if (reply.json !== undefined) {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(reply.json);
      } else if (reply.raw !== undefined) {
        headers['content-type'] = reply.contentType ?? 'text/plain';
        payload = reply.raw;
      }
      res.writeHead(reply.status ?? 200, headers);
      res.end(payload);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    enqueue: (...r) => void queue.push(...r),
    reset: () => {
      requests.length = 0;
      queue.length = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// ---- builders for scripted Messages API bodies ----------------------------------------------

export const textBlock = (text: string) => ({ type: 'text', text });
export const toolUseBlock = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
export const thinkingBlock = (thinking: string, signature: string) => ({ type: 'thinking', thinking, signature });
export const redactedThinkingBlock = (data: string) => ({ type: 'redacted_thinking', data });

export function message(
  content: unknown[],
  stopReason: string | null,
  usage: Record<string, number> = { input_tokens: 120, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
): Record<string, unknown> {
  return {
    id: 'msg_fake_01',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-6',
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage,
  };
}

export const apiError = (type: string, message: string) => ({ type: 'error', error: { type, message } });
