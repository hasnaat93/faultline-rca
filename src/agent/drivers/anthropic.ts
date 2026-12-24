import Anthropic from '@anthropic-ai/sdk';
import { DriverError } from '../types';
import type { Driver, Step, StepRequest, StepResponse, ToolCall, ToolResultMessage, Usage } from '../types';

/**
 * Official Anthropic SDK, Messages API, manual tool-use loop (docs/plan.md 3.7).
 *
 * STATUS: contract-tested against a fake HTTP server (tests/fake-anthropic.ts,
 * tests/anthropic.contract.test.ts). It has NOT been run against the live API: no API key was
 * available when this repo was built. Treat its behaviour against the real service as unverified.
 *
 * What it does, per `nextStep`:
 * - renders the transcript to Messages API messages: assistant turns echo the stored provider
 *   blocks unchanged (thinking blocks included), ALL results of one step's parallel calls go in
 *   ONE user message, tool errors carry `is_error: true`;
 * - sends the role's tools as `input_schema`, never a `tool_choice` (forced choice is a 400 on
 *   the target model), no `thinking` parameter (always on for the target model);
 * - sets three cache breakpoints: the last tool definition, the system prompt, and a moving one
 *   on the last block of the last user turn;
 * - checks `stop_reason` BEFORE reading any `tool_use` block. Only `tool_use` yields tool calls.
 *   `refusal`, `max_tokens` and `schema_enforcement_failed` are typed errors, so a truncated or
 *   refused tool call is never returned to the loop, let alone executed;
 * - retries 429 and 529 itself, a bounded number of times, honouring `retry-after`. The SDK's
 *   own retries are switched off so the count and the waits are visible and testable;
 * - never puts the API key into an error message or a log line.
 *
 * The driver never executes a tool and never imports `src/tools/`.
 *
 * Usage note for the loop: with prompt caching, `usage.inputTokens` is only the uncached tail.
 * A cumulative input-token cap has to add `cacheReadTokens` and `cacheCreationTokens` too.
 * `costUsd` is left unset: the API does not return a price and this driver does not guess one.
 */
export interface AnthropicDriverOptions {
  apiKey?: string;
  model?: string;
  /** Point the SDK at a fake server in tests. */
  baseURL?: string;
  /** Includes the thinking tokens. Default 16000. */
  maxTokens?: number;
  /** Sent as `output_config.effort` only when set. */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** How many times a 429 or 529 is retried inside one step. Default 2. */
  maxRetries?: number;
  /** A `retry-after` longer than this is not waited for: the step fails as retryable instead. Default 30,000. */
  maxRetryDelayMs?: number;
  /** Per request timeout. Default 120,000. */
  timeoutMs?: number;
  /** Test hook. Must resolve after `ms` and reject if `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Receives short, key-free diagnostics (status, attempt, wait, token counts). Default: nothing. */
  log?: (line: string) => void;
}

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-6';
const NOTE_MAX = 200;

type Json = Record<string, unknown>;
type HeaderReader = { get(name: string): string | null };

/** `cache_control` marker used for every breakpoint. */
const EPHEMERAL = { type: 'ephemeral' } as const;

export function createAnthropicDriver(opts: AnthropicDriverOptions = {}): Driver {
  const model = opts.model ?? DEFAULT_ANTHROPIC_MODEL;
  const maxTokens = opts.maxTokens ?? 16_000;
  const maxRetries = opts.maxRetries ?? 2;
  const maxRetryDelayMs = opts.maxRetryDelayMs ?? 30_000;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const sleep = opts.sleep ?? defaultSleep;
  const log = opts.log ?? (() => {});
  const secret = (): string | undefined => opts.apiKey ?? process.env.ANTHROPIC_API_KEY ?? undefined;

  // The SDK is built lazily so that importing this module never needs a key.
  let client: Anthropic | undefined;
  const getClient = (): Anthropic => {
    client ??= new Anthropic({
      apiKey: secret() ?? null,
      baseURL: opts.baseURL,
      maxRetries: 0,
      timeout: timeoutMs,
      logLevel: 'off',
    });
    return client;
  };

  return {
    name: 'anthropic',
    async nextStep(req: StepRequest, signal?: AbortSignal): Promise<StepResponse> {
      if (signal?.aborted) throw new DriverError('transport', 'request aborted before it was sent');
      if (!secret()) {
        throw new DriverError('transport', 'no API key configured: set ANTHROPIC_API_KEY or pass apiKey', false);
      }
      const body = buildRequestBody(req, { model, maxTokens, effort: opts.effort });
      const promptChars = JSON.stringify([body.system, body.tools, body.messages]).length;
      const started = Date.now();

      let attempt = 0;
      for (;;) {
        let raw: unknown;
        try {
          raw = await getClient().messages.create(body as never, { signal, timeout: timeoutMs, maxRetries: 0 });
        } catch (err) {
          const mapped = mapError(err, secret());
          const retryable = mapped.status === 429 || mapped.status === 529;
          if (!retryable || attempt >= maxRetries) {
            log(`anthropic step seq=${req.seq} failed: ${mapped.error.kind} status=${mapped.status ?? 'none'} attempts=${attempt + 1}`);
            throw mapped.error;
          }
          const wait = retryDelayMs(mapped.headers, attempt);
          if (wait > maxRetryDelayMs) {
            log(`anthropic step seq=${req.seq} status=${mapped.status}: retry-after ${wait} ms exceeds the bound, giving up`);
            throw mapped.error;
          }
          log(`anthropic step seq=${req.seq} status=${mapped.status}: retry ${attempt + 1} of ${maxRetries} in ${wait} ms`);
          attempt += 1;
          try {
            await sleep(wait, signal);
          } catch {
            throw new DriverError('transport', 'request aborted while waiting to retry');
          }
          continue;
        }
        const out = mapResponse(raw, Date.now() - started, promptChars);
        log(
          `anthropic step seq=${req.seq} ok: in=${out.usage.inputTokens} out=${out.usage.outputTokens} ` +
            `cache_read=${out.usage.cacheReadTokens ?? 0} cache_write=${out.usage.cacheCreationTokens ?? 0} calls=${out.step.toolCalls.length}`,
        );
        return out;
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Request

export interface RequestBodyOptions {
  model: string;
  maxTokens: number;
  effort?: string;
}

/** The exact JSON the driver sends. Pure, so tests can inspect it without a server. */
export function buildRequestBody(req: StepRequest, o: RequestBodyOptions): Json {
  const tools = req.tools.map((t, i) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputJsonSchema,
    ...(i === req.tools.length - 1 ? { cache_control: EPHEMERAL } : {}),
  }));
  const messages = renderMessages(req);
  markLastUserBlock(messages);
  const body: Json = {
    model: o.model,
    max_tokens: o.maxTokens,
    system: [{ type: 'text', text: req.system, cache_control: EPHEMERAL }],
    messages,
  };
  if (tools.length > 0) body.tools = tools;
  if (o.effort) body.output_config = { effort: o.effort };
  // Deliberately no `tool_choice` and no `thinking`.
  return body;
}

interface Msg {
  role: 'user' | 'assistant';
  content: Json[];
}

export function renderMessages(req: StepRequest): Msg[] {
  const out: Msg[] = [];
  const push = (role: Msg['role'], blocks: Json[]): void => {
    const last = out[out.length - 1];
    // Two user turns in a row are one user message (tool results stay first, as the API needs).
    if (last && last.role === role && role === 'user') last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of req.transcript) {
    if (m.kind === 'user') {
      push('user', [{ type: 'text', text: m.text }]);
    } else if (m.kind === 'assistant') {
      push('assistant', assistantBlocks(m.step.toolCalls, m.step.text, m.providerBlocks));
    } else {
      push('user', m.results.map(toolResultBlock));
    }
  }
  return out;
}

function toolResultBlock(r: ToolResultMessage): Json {
  return {
    type: 'tool_result',
    tool_use_id: r.callId,
    content: r.content,
    ...(r.isError ? { is_error: true } : {}),
  };
}

/**
 * Provider blocks are the response content exactly as the API returned it. If they hold the
 * visible blocks (text or tool_use) they ARE the assistant turn. If they hold only thinking
 * blocks, they go first and the step's text and calls are appended.
 */
function assistantBlocks(calls: ToolCall[], text: string | undefined, provider: unknown[] | undefined): Json[] {
  const fresh = (): Json[] => [
    ...(text ? [{ type: 'text', text }] : []),
    ...calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })),
  ];
  if (!provider || provider.length === 0) return fresh();
  const blocks = structuredClone(provider) as Json[];
  const complete = blocks.some((b) => b.type === 'text' || b.type === 'tool_use');
  if (!complete) return [...blocks, ...fresh()];
  const ids = blocks.filter((b) => b.type === 'tool_use').map((b) => b.id);
  const want = calls.map((c) => c.id);
  if (ids.length !== want.length || ids.some((id, i) => id !== want[i])) {
    throw new DriverError('malformed', 'provider blocks and the step disagree about tool call ids; refusing to build the request');
  }
  return blocks;
}

/** Moving breakpoint: the last block of the last user message. Earlier user turns carry none. */
function markLastUserBlock(messages: Msg[]): void {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Msg;
    if (m.role !== 'user') continue;
    const last = m.content[m.content.length - 1];
    if (last) last.cache_control = EPHEMERAL;
    return;
  }
}

// ---------------------------------------------------------------------------------------------
// Response

export function mapResponse(raw: unknown, durationMs: number, promptChars: number): StepResponse {
  if (!isObject(raw) || !Array.isArray(raw.content) || !isObject(raw.usage)) {
    throw new DriverError('malformed', 'the API response is not a message (missing content or usage)', true);
  }
  const stop = raw.stop_reason;
  // Stop reason first. Nothing below may run for a refused, truncated or unenforced turn.
  switch (stop) {
    case 'refusal':
      throw new DriverError('refusal', 'the model refused this step (stop_reason refusal); no tool was run', false);
    case 'max_tokens':
      throw new DriverError('max_tokens', 'the output hit max_tokens; a possibly truncated tool call was discarded', false);
    case 'model_context_window_exceeded':
      throw new DriverError('max_tokens', 'the context window was exceeded; the turn was discarded', false);
    case 'schema_enforcement_failed':
      throw new DriverError('schema_enforcement_failed', 'the output never matched the tool schema; the turn was discarded', true);
    case 'tool_use':
    case 'end_turn':
    case 'stop_sequence':
      break;
    default:
      throw new DriverError('malformed', `unexpected stop_reason ${JSON.stringify(typeof stop === 'string' ? stop.slice(0, 40) : stop)}`, false);
  }

  const blocks = raw.content as unknown[];
  if (!blocks.every((b) => isObject(b) && typeof b.type === 'string')) {
    throw new DriverError('malformed', 'the API response has a content block without a type', true);
  }
  const typed = blocks as Json[];
  const texts = typed.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string);
  const toolBlocks = typed.filter((b) => b.type === 'tool_use');
  if (stop !== 'tool_use' && toolBlocks.length > 0) {
    throw new DriverError('malformed', `tool_use blocks arrived with stop_reason ${String(stop)}; discarded`, true);
  }
  if (stop === 'tool_use' && toolBlocks.length === 0) {
    throw new DriverError('malformed', 'stop_reason tool_use without a tool_use block', true);
  }
  const toolCalls: ToolCall[] = toolBlocks.map((b) => {
    if (typeof b.id !== 'string' || typeof b.name !== 'string') {
      throw new DriverError('malformed', 'a tool_use block lacks an id or a name', true);
    }
    return { id: b.id, name: b.name, input: b.input ?? {} };
  });
  const text = texts.join('\n\n').trim();
  if (toolCalls.length === 0 && text === '') {
    throw new DriverError('malformed', 'the response has neither text nor tool calls', true);
  }

  const step: Step = {
    note: text !== '' ? shortNote(text) : derivedNote(toolCalls),
    toolCalls,
    ...(text !== '' ? { text } : {}),
  };
  const u = raw.usage as Json;
  const usage: Usage = {
    inputTokens: num(u.input_tokens),
    outputTokens: num(u.output_tokens),
    cacheReadTokens: num(u.cache_read_input_tokens),
    cacheCreationTokens: num(u.cache_creation_input_tokens),
    durationMs,
    promptChars,
  };
  return { step, usage, providerBlocks: structuredClone(blocks) };
}

/** First sentence of the model's own text, at most 200 characters. Never thinking text. */
export function shortNote(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= NOTE_MAX) return flat;
  const head = flat.slice(0, NOTE_MAX);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
  if (end >= 40) return head.slice(0, end + 1);
  return head.slice(0, NOTE_MAX - 3).trimEnd() + '...';
}

/** When the model sent calls without any text. Built by the driver from tool names, not model words. */
function derivedNote(calls: ToolCall[]): string {
  return shortNote(`Calls ${calls.map((c) => c.name).join(', ')}.`);
}

// ---------------------------------------------------------------------------------------------
// Errors

interface Mapped {
  error: DriverError;
  status?: number;
  headers?: HeaderReader;
}

function mapError(err: unknown, key: string | undefined): Mapped {
  if (err instanceof DriverError) return { error: err };
  if (err instanceof Anthropic.APIUserAbortError) {
    return { error: new DriverError('transport', 'request aborted', false) };
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return { error: new DriverError('transport', 'the request timed out', true) };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { error: new DriverError('transport', 'could not connect to the API', true) };
  }
  if (err instanceof Anthropic.APIError) {
    const status = err.status;
    const detail = describeApiError(err, key);
    const headers = err.headers as HeaderReader | undefined;
    if (status === 429) return { status, headers, error: new DriverError('rate_limited', `HTTP 429 ${detail}`, true) };
    if (status === 529) return { status, headers, error: new DriverError('transport', `HTTP 529 overloaded ${detail}`, true) };
    if (status === 401 || status === 403) {
      return { status, error: new DriverError('transport', `authentication failed (HTTP ${status}) ${detail}`, false) };
    }
    if (status === 400 || status === 413 || status === 422) {
      return { status, error: new DriverError('malformed', `the API rejected the request (HTTP ${status}) ${detail}`, false) };
    }
    if (typeof status === 'number' && status >= 500) {
      return { status, error: new DriverError('transport', `server error (HTTP ${status}) ${detail}`, true) };
    }
    return { status, error: new DriverError('transport', `HTTP ${String(status)} ${detail}`, false) };
  }
  if (err instanceof SyntaxError) {
    return { error: new DriverError('malformed', 'the API response body is not valid JSON', true) };
  }
  const name = err instanceof Error ? err.name : typeof err;
  return { error: new DriverError('transport', `unexpected error (${redact(name, key)})`, false) };
}

/** Status text built from the error type and message only, with any key removed. No headers, no request. */
function describeApiError(err: InstanceType<typeof Anthropic.APIError>, key: string | undefined): string {
  const body = err.error as { error?: { type?: unknown; message?: unknown }; type?: unknown } | undefined;
  const inner = body?.error;
  const type = typeof inner?.type === 'string' ? inner.type : typeof body?.type === 'string' ? body.type : 'error';
  const message = typeof inner?.message === 'string' ? inner.message : '';
  return redact(`(${type})${message ? ': ' + message : ''}`, key).slice(0, 300);
}

/** Removes the configured key and anything shaped like an Anthropic key. */
export function redact(text: string, key: string | undefined): string {
  let out = text;
  if (key && key.length >= 4) out = out.replace(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[redacted]');
  return out.replace(/sk-ant-[A-Za-z0-9_-]{4,}/gi, '[redacted]');
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** Milliseconds to wait: `retry-after-ms`, then `retry-after` (seconds or a date), else exponential. */
function retryDelayMs(headers: HeaderReader | undefined, attempt: number): number {
  const rawMs = headers?.get('retry-after-ms');
  if (rawMs) {
    const ms = Number(rawMs);
    if (Number.isFinite(ms) && ms >= 0) return Math.ceil(ms);
  }
  const ra = headers?.get('retry-after');
  if (ra) {
    const s = Number(ra);
    if (Number.isFinite(s) && s >= 0) return Math.ceil(s * 1000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  }
  return Math.min(500 * 2 ** attempt, 8_000);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const onAbort = (): void => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
