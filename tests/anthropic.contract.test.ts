import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { specsForRole } from '@/contract/registry';
import { buildRequestBody, createAnthropicDriver, DEFAULT_ANTHROPIC_MODEL, shortNote } from '@/agent/drivers/anthropic';
import { DriverError } from '@/agent/types';
import type { StepRequest, TranscriptMessage } from '@/agent/types';
import {
  apiError,
  message,
  redactedThinkingBlock,
  startFakeAnthropic,
  textBlock,
  thinkingBlock,
  toolUseBlock,
} from './fake-anthropic';
import type { FakeAnthropic, Reply } from './fake-anthropic';

/**
 * AC12, Anthropic half. The driver talks to a local fake HTTP server through the real SDK
 * (`baseURL`). Nothing here touches the live API, which was never run in this repo.
 */

// Built at run time so no key-shaped string sits in the source tree.
const KEY = ['sk', 'ant', 'api03', randomBytes(12).toString('hex')].join('-');

let fake: FakeAnthropic;
beforeAll(async () => {
  fake = await startFakeAnthropic();
});
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.reset();
});

const tools = specsForRole('orchestrator');

function request(transcript: TranscriptMessage[], seq = 0): StepRequest {
  return { role: 'orchestrator', phase: 'investigate', seq, system: 'You are the investigator. SYSTEM-MARK', transcript, tools };
}

const sleeps: number[] = [];
const sleep = async (ms: number): Promise<void> => {
  sleeps.push(ms);
};
beforeEach(() => {
  sleeps.length = 0;
});

function driver(extra: Parameters<typeof createAnthropicDriver>[0] = {}, log?: (l: string) => void) {
  return createAnthropicDriver({ apiKey: KEY, baseURL: fake.url, sleep, log, ...extra });
}

const user: TranscriptMessage = { kind: 'user', text: 'Investigate INC-1042.' };
/** SDK 1.25 sends the key as `Authorization: Bearer ...`; older ones used `x-api-key`. Accept either. */
const sentKey = (h: Record<string, unknown>): string | undefined =>
  (typeof h['x-api-key'] === 'string' ? h['x-api-key'] : undefined) ??
  (typeof h.authorization === 'string' ? h.authorization.replace(/^Bearer /, '') : undefined);
const countMarkers = (raw: string): number => (raw.match(/"cache_control"/g) ?? []).length;

describe('request shape', () => {
  it('sends model, tools as input_schema, system, and never tool_choice or thinking', async () => {
    fake.enqueue({ json: message([textBlock('Starting with the sources.'), toolUseBlock('toolu_1', 'list_sources', {})], 'tool_use') });
    await driver().nextStep(request([user]));
    const r = fake.requests[0]!;
    expect(r.method).toBe('POST');
    expect(r.url).toBe('/v1/messages');
    expect(sentKey(r.headers)).toBe(KEY);
    const b = r.body;
    expect(b.model).toBe('claude-opus-5-6');
    expect(DEFAULT_ANTHROPIC_MODEL).toBe('claude-opus-5-6');
    expect(b.max_tokens).toBeGreaterThan(0);
    expect('tool_choice' in b).toBe(false);
    expect('thinking' in b).toBe(false);
    expect('stream' in b).toBe(false);
    expect(b.tools.map((t: any) => t.name)).toEqual(tools.map((t) => t.name));
    for (const [i, t] of b.tools.entries()) {
      expect(t.input_schema).toEqual(tools[i]!.inputJsonSchema);
      expect(t.description).toBe(tools[i]!.description);
    }
    expect(b.system).toEqual([{ type: 'text', text: 'You are the investigator. SYSTEM-MARK', cache_control: { type: 'ephemeral' } }]);
    expect(b.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Investigate INC-1042.', cache_control: { type: 'ephemeral' } }] },
    ]);
  });

  it('overrides the model and effort when asked, and keeps the default otherwise', async () => {
    fake.enqueue({ json: message([textBlock('ok')], 'end_turn') });
    await driver({ model: 'claude-sonnet-5-6', effort: 'high', maxTokens: 4000 }).nextStep(request([user]));
    const b = fake.requests[0]!.body;
    expect(b.model).toBe('claude-sonnet-5-6');
    expect(b.max_tokens).toBe(4000);
    expect(b.output_config).toEqual({ effort: 'high' });
  });

  it('builds the same body without a server (pure function)', () => {
    const body = buildRequestBody(request([user]), { model: 'm', maxTokens: 10 });
    expect(body.model).toBe('m');
    expect('output_config' in body).toBe(false);
  });
});

describe('parallel calls, results in one user message, cache breakpoints', () => {
  const assistant1 = {
    kind: 'assistant' as const,
    step: {
      note: 'Look at changes and logs together.',
      toolCalls: [
        { id: 'toolu_a', name: 'list_changes', input: { from: '2026-03-14T00:00:00Z', to: '2026-03-14T12:00:00Z' } },
        { id: 'toolu_b', name: 'search_logs', input: { from: '2026-03-14T05:00:00Z', to: '2026-03-14T06:00:00Z' } },
      ],
    },
  };
  const results1 = {
    kind: 'tool_results' as const,
    results: [
      { callId: 'toolu_a', name: 'list_changes', content: '{"items":[]}', isError: false },
      { callId: 'toolu_b', name: 'search_logs', content: '{"error":"bad window"}', isError: true },
    ],
  };
  const assistant2 = {
    kind: 'assistant' as const,
    step: { note: 'Retry the window.', toolCalls: [{ id: 'toolu_c', name: 'search_logs', input: { from: 'x', to: 'y' } }] },
  };
  const results2 = {
    kind: 'tool_results' as const,
    results: [{ callId: 'toolu_c', name: 'search_logs', content: '{"items":[]}', isError: false }],
  };

  it('maps a two-call turn to two calls with ids, a note from the text block and usage', async () => {
    fake.enqueue({
      json: message(
        [
          textBlock('Checking changes and logs in one go.'),
          toolUseBlock('toolu_p1', 'list_changes', { from: 'a', to: 'b' }),
          toolUseBlock('toolu_p2', 'search_logs', { from: 'c', to: 'd', contains: 'fallback' }),
        ],
        'tool_use',
        { input_tokens: 11, output_tokens: 22, cache_creation_input_tokens: 33, cache_read_input_tokens: 44 },
      ),
    });
    const res = await driver().nextStep(request([user]));
    expect(res.step.toolCalls).toEqual([
      { id: 'toolu_p1', name: 'list_changes', input: { from: 'a', to: 'b' } },
      { id: 'toolu_p2', name: 'search_logs', input: { from: 'c', to: 'd', contains: 'fallback' } },
    ]);
    expect(res.step.note).toBe('Checking changes and logs in one go.');
    expect(res.step.text).toBe('Checking changes and logs in one go.');
    expect(res.usage).toMatchObject({ inputTokens: 11, outputTokens: 22, cacheCreationTokens: 33, cacheReadTokens: 44 });
    expect(res.usage.promptChars).toBeGreaterThan(1000);
    expect(res.usage.durationMs).toBeGreaterThanOrEqual(0);
    expect(res.usage.costUsd).toBeUndefined();
    expect(res.providerBlocks).toHaveLength(3);
  });

  it('puts all parallel results into ONE user message, flags errors, and marks exactly three breakpoints', async () => {
    fake.enqueue({ json: message([toolUseBlock('toolu_d', 'check_claim', {})], 'tool_use') });
    await driver().nextStep(request([user, assistant1, results1, assistant2, results2], 2));
    const r = fake.requests[0]!;
    const msgs = r.body.messages;
    expect(msgs.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
    // Two results of step 1 sit in the same message.
    expect(msgs[2].content.map((b: any) => b.type)).toEqual(['tool_result', 'tool_result']);
    expect(msgs[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 'toolu_a', content: '{"items":[]}' });
    expect(msgs[2].content[1]).toEqual({
      type: 'tool_result',
      tool_use_id: 'toolu_b',
      content: '{"error":"bad window"}',
      is_error: true,
    });
    // Assistant turns carry their tool_use blocks with the loop's ids.
    expect(msgs[1].content.filter((b: any) => b.type === 'tool_use').map((b: any) => b.id)).toEqual(['toolu_a', 'toolu_b']);
    // Exactly three markers: last tool, system, last block of the last user turn. None on earlier turns.
    expect(countMarkers(r.rawBody)).toBe(3);
    expect(r.body.tools.at(-1).cache_control).toEqual({ type: 'ephemeral' });
    expect(r.body.tools.slice(0, -1).some((t: any) => 'cache_control' in t)).toBe(false);
    expect(r.body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(msgs[4].content.at(-1).cache_control).toEqual({ type: 'ephemeral' });
    for (const i of [0, 1, 2, 3]) expect(JSON.stringify(msgs[i])).not.toContain('cache_control');
  });

  it('merges a nudge that follows tool results into the same user message, after the results', async () => {
    fake.enqueue({ json: message([textBlock('done')], 'end_turn') });
    await driver().nextStep(request([user, assistant1, results1, { kind: 'user', text: 'Finish by calling submit_rca.' }], 1));
    const last = fake.requests[0]!.body.messages.at(-1);
    expect(last.content.map((b: any) => b.type)).toEqual(['tool_result', 'tool_result', 'text']);
    expect(countMarkers(fake.requests[0]!.rawBody)).toBe(3);
  });
});

describe('thinking blocks', () => {
  const thinking = thinkingBlock('private reasoning that must not leak into the note', 'SIG-ABC-123==');

  it('are echoed back unchanged, in order, in the next request', async () => {
    const content = [
      thinking,
      textBlock('Reading the metric first.'),
      toolUseBlock('toolu_t1', 'get_metric', { series: 'slots_offered_z3' }),
    ];
    fake.enqueue({ json: message(content, 'tool_use') });
    const first = await driver().nextStep(request([user]));
    expect(first.providerBlocks).toEqual(content);
    expect(first.step.note).toBe('Reading the metric first.');
    expect(first.step.note).not.toContain('private reasoning');
    expect(JSON.stringify(first.step)).not.toContain('private reasoning');

    fake.enqueue({ json: message([textBlock('Next.')], 'end_turn') });
    await driver().nextStep(
      request(
        [
          user,
          { kind: 'assistant', step: first.step, providerBlocks: first.providerBlocks },
          { kind: 'tool_results', results: [{ callId: 'toolu_t1', name: 'get_metric', content: '{}', isError: false }] },
        ],
        1,
      ),
    );
    const sent = fake.requests[1]!.body.messages[1];
    expect(sent.role).toBe('assistant');
    expect(sent.content).toEqual(content);
    expect(sent.content[0]).toEqual(thinking);
  });

  it('keeps redacted thinking blocks too, and puts thinking-only provider blocks before the step', async () => {
    const redacted = redactedThinkingBlock('ENCRYPTED==');
    fake.enqueue({ json: message([textBlock('ok')], 'end_turn') });
    await driver().nextStep(
      request([
        user,
        {
          kind: 'assistant',
          step: { note: 'n', text: 'Looking.', toolCalls: [{ id: 'toolu_z', name: 'list_sources', input: {} }] },
          providerBlocks: [thinking, redacted],
        },
        { kind: 'tool_results', results: [{ callId: 'toolu_z', name: 'list_sources', content: '{}', isError: false }] },
      ]),
    );
    const sent = fake.requests[0]!.body.messages[1].content;
    expect(sent).toEqual([thinking, redacted, { type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'toolu_z', name: 'list_sources', input: {} }]);
  });

  it('refuses to build a request when provider blocks and the step disagree about call ids', async () => {
    await expect(
      driver().nextStep(
        request([
          user,
          {
            kind: 'assistant',
            step: { note: 'n', toolCalls: [{ id: 'toolu_OTHER', name: 'list_sources', input: {} }] },
            providerBlocks: [toolUseBlock('toolu_1', 'list_sources', {})],
          },
        ]),
      ),
    ).rejects.toMatchObject({ kind: 'malformed' });
    expect(fake.requests).toHaveLength(0);
  });
});

describe('stop reasons that must never yield a tool call', () => {
  const cases: Array<[string, unknown[], string]> = [
    ['refusal', [textBlock('I cannot help with that.'), toolUseBlock('toolu_h', 'search_logs', { from: '2026-03-14T05' })], 'refusal'],
    ['max_tokens', [toolUseBlock('toolu_m', 'search_logs', { from: '2026-03-14T05:00:00Z', to: '2026-03-14T0' })], 'max_tokens'],
    ['schema_enforcement_failed', [toolUseBlock('toolu_s', 'query_rows', { table: 'zones' })], 'schema_enforcement_failed'],
    ['model_context_window_exceeded', [toolUseBlock('toolu_c', 'list_sources', {})], 'max_tokens'],
  ];
  for (const [stop, content, kind] of cases) {
    it(`${stop} becomes DriverError(${kind}) and the half tool call is dropped`, async () => {
      fake.enqueue({ json: message(content, stop) });
      const p = driver().nextStep(request([user]));
      await expect(p).rejects.toBeInstanceOf(DriverError);
      await expect(p).rejects.toMatchObject({ kind });
      expect(fake.requests).toHaveLength(1);
    });
  }

  it('flags refusal as not retryable and schema_enforcement_failed as retryable', async () => {
    fake.enqueue({ json: message([], 'refusal') }, { json: message([], 'schema_enforcement_failed') });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'refusal', retryable: false });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'schema_enforcement_failed', retryable: true });
  });

  it('does not trust tool_use blocks under any other stop reason, and rejects unknown reasons', async () => {
    fake.enqueue(
      { json: message([toolUseBlock('toolu_x', 'list_sources', {})], 'end_turn') },
      { json: message([textBlock('x')], 'pause_turn') },
      { json: message([textBlock('x')], null) },
      { json: message([textBlock('only text')], 'tool_use') },
    );
    for (let i = 0; i < 4; i++) {
      await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'malformed' });
    }
  });

  it('accepts a text-only end_turn as a step with no calls', async () => {
    fake.enqueue({ json: message([textBlock('I have nothing more to call.')], 'end_turn') });
    const res = await driver().nextStep(request([user]));
    expect(res.step.toolCalls).toEqual([]);
    expect(res.step.text).toBe('I have nothing more to call.');
  });
});

describe('rate limits and overload', () => {
  const rate = (retryAfter?: string): Reply => ({
    status: 429,
    headers: retryAfter ? { 'retry-after': retryAfter } : {},
    json: apiError('rate_limit_error', 'slow down'),
  });
  const ok = { json: message([textBlock('Back again.')], 'end_turn') };

  it('retries 429 after the retry-after wait, then succeeds', async () => {
    fake.enqueue(rate('3'), ok);
    const res = await driver().nextStep(request([user]));
    expect(res.step.note).toBe('Back again.');
    expect(fake.requests).toHaveLength(2);
    expect(sleeps).toEqual([3000]);
  });

  it('prefers retry-after-ms and falls back to exponential backoff without a header', async () => {
    fake.enqueue({ status: 429, headers: { 'retry-after-ms': '250' }, json: apiError('rate_limit_error', 'x') }, rate(), ok);
    await driver().nextStep(request([user]));
    expect(sleeps).toEqual([250, 1000]);
  });

  it('retries 529 and then succeeds', async () => {
    fake.enqueue({ status: 529, headers: { 'retry-after': '1' }, json: apiError('overloaded_error', 'busy') }, ok);
    const res = await driver().nextStep(request([user]));
    expect(res.step.toolCalls).toEqual([]);
    expect(fake.requests).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
  });

  it('is bounded: gives up after maxRetries and reports a retryable rate_limited error', async () => {
    fake.enqueue(rate('1'), rate('1'), rate('1'), rate('1'), ok);
    await expect(driver({ maxRetries: 2 }).nextStep(request([user]))).rejects.toMatchObject({ kind: 'rate_limited', retryable: true });
    expect(fake.requests).toHaveLength(3);
    expect(sleeps).toEqual([1000, 1000]);
  });

  it('persistent 529 ends as a retryable transport error', async () => {
    fake.enqueue(...Array.from({ length: 3 }, () => ({ status: 529, json: apiError('overloaded_error', 'busy') })));
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'transport', retryable: true });
    expect(fake.requests).toHaveLength(3);
  });

  it('does not wait for a retry-after beyond the bound', async () => {
    fake.enqueue(rate('600'), ok);
    await expect(driver({ maxRetryDelayMs: 30_000 }).nextStep(request([user]))).rejects.toMatchObject({ kind: 'rate_limited', retryable: true });
    expect(fake.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('with the real sleep, honours a short retry-after', async () => {
    fake.enqueue(rate('0'), ok);
    const t0 = Date.now();
    await createAnthropicDriver({ apiKey: KEY, baseURL: fake.url }).nextStep(request([user]));
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(fake.requests).toHaveLength(2);
  });

  it('stops waiting when the signal aborts', async () => {
    fake.enqueue(rate('5'), ok);
    const ac = new AbortController();
    const slowSleep = (_ms: number, signal?: AbortSignal) =>
      new Promise<void>((_res, rej) => {
        signal?.addEventListener('abort', () => rej(new Error('aborted')));
        queueMicrotask(() => ac.abort());
      });
    await expect(driver({ sleep: slowSleep }).nextStep(request([user]), ac.signal)).rejects.toMatchObject({ kind: 'transport' });
  });
});

describe('malformed and failing responses', () => {
  it('a 200 with a non-JSON body is malformed', async () => {
    fake.enqueue({ raw: 'upstream proxy says hello', contentType: 'text/html' });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('a 200 with a broken JSON body is malformed', async () => {
    fake.enqueue({ raw: '{"content": [ {"type": "tex', contentType: 'application/json' });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('JSON without content or usage is malformed', async () => {
    fake.enqueue({ json: { id: 'msg_1', type: 'message', stop_reason: 'end_turn' } });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'malformed' });
    fake.enqueue({ json: message([{ no: 'type' }], 'end_turn') });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'malformed' });
    fake.enqueue({ json: message([toolUseBlock(undefined as unknown as string, 'x', {})], 'tool_use') });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('an empty turn is malformed', async () => {
    fake.enqueue({ json: message([], 'end_turn') });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('a 400 is a non-retryable malformed error that carries the server message', async () => {
    fake.enqueue({ status: 400, json: apiError('invalid_request_error', 'tool_choice: type "any" is not supported for this model.') });
    const p = driver().nextStep(request([user]));
    await expect(p).rejects.toMatchObject({ kind: 'malformed', retryable: false });
    await expect(p).rejects.toThrow(/tool_choice/);
  });

  it('a 500 is a retryable transport error and a refused connection too', async () => {
    fake.enqueue({ status: 500, json: apiError('api_error', 'boom') });
    await expect(driver().nextStep(request([user]))).rejects.toMatchObject({ kind: 'transport', retryable: true });
    await expect(
      createAnthropicDriver({ apiKey: KEY, baseURL: 'http://127.0.0.1:9', sleep }).nextStep(request([user])),
    ).rejects.toMatchObject({ kind: 'transport', retryable: true });
  });

  it('refuses to run without a key and without sending anything', async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      await expect(createAnthropicDriver({ baseURL: fake.url }).nextStep(request([user]))).rejects.toMatchObject({
        kind: 'transport',
        retryable: false,
      });
      expect(fake.requests).toHaveLength(0);
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
  });
});

describe('the API key never leaks', () => {
  const spies: Array<ReturnType<typeof vi.spyOn>> = [];
  const captured: string[] = [];
  beforeEach(() => {
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spies.push(vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void captured.push(a.map(String).join(' '))));
    }
    const w = vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown) => (captured.push(String(c)), true));
    const o = vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown) => (captured.push(String(c)), true));
    spies.push(w as never, o as never);
  });
  afterEach(() => {
    for (const s of spies.splice(0)) s.mockRestore();
    captured.length = 0;
  });

  it('a 401 that echoes the received key back is redacted from the thrown error, its fields and every log', async () => {
    const lines: string[] = [];
    fake.enqueue((req) => ({
      status: 401,
      json: apiError('authentication_error', `invalid x-api-key: ${String(sentKey(req.headers))} (also ${String(sentKey(req.headers)).toUpperCase()})`),
    }));
    let thrown: unknown;
    try {
      await driver({}, (l) => lines.push(l)).nextStep(request([user]));
    } catch (e) {
      thrown = e;
    }
    // The server did receive the key, so the absence below is a real check.
    expect(sentKey(fake.requests[0]!.headers)).toBe(KEY);
    expect(thrown).toBeInstanceOf(DriverError);
    const err = thrown as DriverError;
    expect(err.kind).toBe('transport');
    expect(err.retryable).toBe(false);
    expect(err.message).toContain('401');
    const everything = [err.message, err.stack ?? '', JSON.stringify(err, Object.getOwnPropertyNames(err)), String((err as any).cause ?? ''), ...lines, ...captured].join('\n');
    expect(everything).not.toContain(KEY);
    expect(everything.toLowerCase()).not.toContain(KEY.toLowerCase());
    expect(everything).not.toMatch(/sk-ant-/);
    expect(lines.length).toBeGreaterThan(0);
    expect((err as any).cause).toBeUndefined();
  });

  it('keeps the key out of logs on success and on retries too', async () => {
    const lines: string[] = [];
    fake.enqueue({ status: 429, headers: { 'retry-after': '1' }, json: apiError('rate_limit_error', `key ${KEY} limited`) }, { json: message([textBlock('fine')], 'end_turn') });
    await driver({}, (l) => lines.push(l)).nextStep(request([user]));
    expect([...lines, ...captured].join('\n')).not.toContain(KEY);
    expect(lines.some((l) => /retry 1 of 2/.test(l))).toBe(true);
  });

  it('redacts a key-shaped string that is not the configured key', async () => {
    fake.enqueue({ status: 403, json: apiError('permission_error', 'org key sk-ant-admin01-AAAABBBBCCCC is not allowed') });
    const err = (await driver().nextStep(request([user])).catch((e) => e)) as DriverError;
    expect(err.message).toContain('403');
    expect(err.message).not.toContain('AAAABBBBCCCC');
  });
});

describe('notes', () => {
  it('shortens long text to at most 200 characters, preferring a sentence end', () => {
    const long = 'Z3 lost its profile at 06:10. ' + 'Then the scheduler fell back to a default and offered nothing for a while. '.repeat(6);
    const n = shortNote(long);
    expect(n.length).toBeLessThanOrEqual(200);
    expect(n.endsWith('.')).toBe(true);
    const noStop = shortNote('x'.repeat(500));
    expect(noStop.length).toBe(200);
    expect(noStop.endsWith('...')).toBe(true);
    expect(shortNote('  one\n\n two   three ')).toBe('one two three');
  });

  it('uses the tool names when the model sent no text, never thinking text', async () => {
    fake.enqueue({
      json: message([thinkingBlock('secret chain of thought', 'sig'), toolUseBlock('toolu_n1', 'list_sources', {}), toolUseBlock('toolu_n2', 'list_changes', {})], 'tool_use'),
    });
    const res = await driver().nextStep(request([user]));
    expect(res.step.note).toBe('Calls list_sources, list_changes.');
    expect(res.step.text).toBeUndefined();
  });

  it('caps the note when the text block is long', async () => {
    fake.enqueue({ json: message([textBlock('A'.repeat(900)), toolUseBlock('toolu_l', 'list_sources', {})], 'tool_use') });
    const res = await driver().nextStep(request([user]));
    expect(res.step.note.length).toBeLessThanOrEqual(200);
    expect(res.step.text).toHaveLength(900);
  });
});
