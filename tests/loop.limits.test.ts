import { describe, expect, it } from 'vitest';
import { runRole, type RoleRunInput, type RoleRunOutput } from '@/agent/loop';
import { hashResult } from '@/agent/hash';
import { LIMITS_REPLAY, NUDGE_TEXT, type Limits } from '@/agent/limits';
import { DriverError, type Driver, type TranscriptMessage } from '@/agent/types';
import { RcaSchema, ReviewSchema } from '@/rca/model';
import { call, createScriptedDriver, step, type ScriptedEntry } from './helpers/scripted-driver';
import { createFakeClient, err, ok, type FakeScript } from './helpers/fake-client';

const FROM = '2026-03-14T06:00:00Z';
const TO = '2026-03-14T07:00:00Z';
const LOGS = { from: FROM, to: TO };

const RCA = {
  outcome: 'insufficient_evidence',
  summary: 'Not enough evidence to name a cause.',
  claims: ['C1', 'C2', 'C3'].map((id) => ({ id, text: `Claim ${id}.`, role: 'fact', label: 'unverified', citations: [] })),
};
const REVIEW = { verdict: 'approve', objections: [], checked: ['C1'] };

interface Ctx {
  driver: ReturnType<typeof createScriptedDriver>;
  client: ReturnType<typeof createFakeClient>;
  out: RoleRunOutput;
}

async function run(entries: ScriptedEntry[], opts: { role?: 'orchestrator' | 'reviewer'; phase?: RoleRunInput['phase']; limits?: Partial<Limits>; script?: FakeScript; extra?: Partial<RoleRunInput> } = {}): Promise<Ctx> {
  const role = opts.role ?? 'orchestrator';
  const driver = createScriptedDriver(entries);
  const client = createFakeClient(opts.script ?? { search_logs: { items: [] } }, { role });
  const out = await runRole({
    role,
    phase: opts.phase ?? (role === 'reviewer' ? 'review' : 'investigate'),
    system: 'SYSTEM',
    prompt: 'PROMPT',
    driver,
    client,
    limits: { ...LIMITS_REPLAY, ...opts.limits },
    startSeq: 0,
    deadlineMs: Date.now() + 60_000,
    ...opts.extra,
  });
  return { driver, client, out };
}

const parse = (s: string) => JSON.parse(s) as { error?: { code: string; message: string; field?: string }; status?: string };
const toolResultMessages = (t: TranscriptMessage[]) => t.filter((m) => m.kind === 'tool_results');
const lastResults = (t: TranscriptMessage[]) => {
  const m = toolResultMessages(t).at(-1);
  if (!m || m.kind !== 'tool_results') throw new Error('no tool_results');
  return m.results;
};
const submit = (id = 's') => step('Submit.', [call(id, 'submit_rca', RCA)]);

describe('loop: finishing', () => {
  it('ends submitted with the parsed terminal input and a continuable transcript', async () => {
    const { out, client, driver } = await run([step('Look.', [call('a', 'search_logs', LOGS)]), submit()]);
    expect(out.end.kind).toBe('submitted');
    if (out.end.kind !== 'submitted') return;
    expect(RcaSchema.parse(out.end.input)).toEqual(out.end.input); // defaults already applied
    expect(client.callCount).toBe(1);
    expect(out.nextSeq).toBe(2);
    expect(out.usage).toEqual({ inputTokens: 200, outputTokens: 20 });
    expect(out.toolCalls).toBe(1); // the terminal call is not counted
    expect(out.transcript.map((m) => m.kind)).toEqual(['user', 'assistant', 'tool_results', 'assistant', 'tool_results']);
    // The accepted submission is acknowledged, so a revision can continue the transcript.
    expect(parse(lastResults(out.transcript)[0]!.content)).toEqual({ status: 'accepted', tool: 'submit_rca' });
    expect(out.trace.map((t) => [t.seq, t.role, t.phase, t.calls.map((c) => c.decision)])).toEqual([
      [0, 'orchestrator', 'investigate', ['allowed']],
      [1, 'orchestrator', 'investigate', ['allowed']],
    ]);
    // The driver saw the system prompt, the tool specs and a snapshot of the transcript at each step.
    expect(driver.requests[0]!.system).toBe('SYSTEM');
    expect(driver.requests[0]!.tools.map((t) => t.name)).toContain('submit_rca');
    expect(driver.requests[0]!.tools.map((t) => t.name)).not.toContain('submit_review');
    expect(driver.requests[0]!.transcript).toEqual([{ kind: 'user', text: 'PROMPT' }]);
    expect(driver.requests[1]!.transcript).toHaveLength(3);
  });

  it('accepts submit_review from the reviewer and records per-step usage', async () => {
    const { out, driver } = await run([{ step: step('Review.', [call('r', 'submit_review', REVIEW)]), usage: { inputTokens: 7, outputTokens: 3, costUsd: 0.01 } }], { role: 'reviewer' });
    expect(out.end).toEqual({ kind: 'submitted', input: ReviewSchema.parse(REVIEW) });
    expect(out.trace[0]!.usage).toEqual({ inputTokens: 7, outputTokens: 3, costUsd: 0.01 });
    expect(out.usage.costUsd).toBe(0.01);
    expect(driver.requests[0]!.tools.map((t) => t.name)).toContain('submit_review');
  });

  it('continues a transcript without mutating the one it was given, and keeps seq going', async () => {
    const first = await run([step('Look.', [call('a', 'search_logs', LOGS)]), submit()]);
    const before = structuredClone(first.out.transcript);
    const second = await run([step('Revise.', [call('b', 'submit_rca', RCA)])], {
      phase: 'revise',
      extra: { transcript: first.out.transcript, prompt: 'REVISE', startSeq: first.out.nextSeq },
    });
    expect(first.out.transcript).toEqual(before);
    expect(second.driver.requests[0]!.seq).toBe(2);
    expect(second.driver.requests[0]!.phase).toBe('revise');
    const sent = second.driver.requests[0]!.transcript;
    expect(sent).toHaveLength(before.length + 1);
    expect(sent.at(-1)).toEqual({ kind: 'user', text: 'REVISE' });
    expect(second.out.end.kind).toBe('submitted');
    expect(second.out.nextSeq).toBe(3);
  });
});

describe('loop: limits (AC8)', () => {
  const lookForever = (n: number): ScriptedEntry[] => Array.from({ length: n }, (_, i) => step('Look.', [call(`c${i}`, 'search_logs', LOGS)]));

  it('stops at the step cap and does not ask the driver again', async () => {
    const { out, driver, client } = await run(lookForever(10), { limits: { orchestratorSteps: 3 } });
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'step_limit' });
    expect(driver.calls).toBe(3);
    expect(out.trace).toHaveLength(3);
    expect(client.callCount).toBe(3);
    expect(out.nextSeq).toBe(3);
  });

  it('uses the reviewer cap for the reviewer and the revision cap for a revision', async () => {
    const r = await run(lookForever(10), { role: 'reviewer', limits: { reviewerSteps: 2, orchestratorSteps: 9 } });
    expect(r.out.end).toMatchObject({ reason: 'step_limit' });
    expect(r.driver.calls).toBe(2);
    const v = await run(lookForever(10), { phase: 'revise', limits: { revisionSteps: 1, orchestratorSteps: 9 } });
    expect(v.out.end).toMatchObject({ reason: 'step_limit' });
    expect(v.driver.calls).toBe(1);
  });

  it('a submission on the last allowed step still succeeds', async () => {
    const { out } = await run([step('Look.', [call('a', 'search_logs', LOGS)]), submit()], { limits: { orchestratorSteps: 2 } });
    expect(out.end.kind).toBe('submitted');
  });

  it('stops at the tool-call cap without executing the step that crosses it', async () => {
    const two = (i: number) => step('Look.', [call(`a${i}`, 'search_logs', LOGS), call(`b${i}`, 'list_sources')]);
    const { out, client, driver } = await run([two(0), two(1), two(2), two(3)], { limits: { orchestratorToolCalls: 5 } });
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'tool_limit' });
    expect(client.callCount).toBe(4);
    expect(driver.calls).toBe(3);
    const last = out.trace.at(-1)!;
    expect(last.calls.map((c) => [c.decision, c.isError])).toEqual([['denied', true], ['denied', true]]);
    // Every call of the refused step is still answered, in one message.
    expect(lastResults(out.transcript).map((r) => r.callId)).toEqual(['a2', 'b2']);
    expect(parse(lastResults(out.transcript)[0]!.content).error?.code).toBe('policy_denied');
  });

  it('anthropic driver: the input token cap counts cache reads and cache creation, and stops before the next step', async () => {
    const usage = { inputTokens: 2, outputTokens: 5, cacheReadTokens: 60, cacheCreationTokens: 40 };
    const look = (i: number) => ({ step: step('Look.', [call(`a${i}`, 'list_sources')]), usage });
    const driver = createScriptedDriver([look(0), look(1), look(2)], { name: 'anthropic' });
    const client = createFakeClient({ list_sources: { services: [] } }, { role: 'orchestrator' });
    const out = await runRole({
      role: 'orchestrator', phase: 'investigate', system: 'S', prompt: 'P', driver, client,
      limits: { ...LIMITS_REPLAY, maxInputTokens: 200 }, startSeq: 0, deadlineMs: Date.now() + 60_000,
    });
    // 102 per step: two steps are 204 >= 200, so the third is never requested.
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'token_limit' });
    expect(driver.calls).toBe(2);
  });

  it('the input token cap does not apply to other drivers', async () => {
    const usage = { inputTokens: 1000, outputTokens: 5 };
    const { out } = await run([{ step: step('Look.', [call('a', 'list_sources')]), usage }, { step: submit(), usage }], { limits: { maxInputTokens: 10 }, script: { list_sources: { services: [] } } });
    expect(out.end.kind).toBe('submitted');
  });

  it('allows exactly the cap, and the terminal call is not counted', async () => {
    const { out, client } = await run([step('Look.', [call('a', 'search_logs', LOGS), call('b', 'list_sources')]), submit()], { limits: { orchestratorToolCalls: 2 } });
    expect(out.end.kind).toBe('submitted');
    expect(client.callCount).toBe(2);
  });

  it('stops at the wall deadline between steps (fake clock)', async () => {
    let t = 1_000;
    const { out, driver, client } = await run(lookForever(5), {
      script: { search_logs: () => { t += 200; return { items: [] }; } },
      extra: { now: () => t, deadlineMs: 1_300 },
    });
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'time_limit' });
    expect(driver.calls).toBe(2); // 1000 -> 1200 -> 1400 (deadline passed before the third step)
    expect(client.callCount).toBe(2);
  });

  it('does not call the driver at all when the deadline has passed', async () => {
    const { out, driver } = await run([submit()], { extra: { deadlineMs: Date.now() - 1 } });
    expect(out.end).toMatchObject({ reason: 'time_limit' });
    expect(driver.calls).toBe(0);
    expect(out.trace).toEqual([]);
  });

  it('gives up on a driver that never answers when the deadline arrives', async () => {
    const started = Date.now();
    const { out, client } = await run([{ hang: true }], { extra: { deadlineMs: started + 60 } });
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'time_limit' });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(client.callCount).toBe(0);
  });

  it('treats a caller abort as a driver_error abort and never executes tools', async () => {
    const ac = new AbortController();
    const p = run([{ hang: true }], { extra: { signal: ac.signal } });
    setTimeout(() => ac.abort(), 20);
    const { out, client } = await p;
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'driver_error' });
    expect(client.callCount).toBe(0);
  });
});

describe('loop: invalid input', () => {
  const bad = (i: number) => step('Bad.', [call(`x${i}`, 'search_logs', { from: 'yesterday', to: TO })]);

  it('returns a field-level is_error to the model and never reaches the client', async () => {
    const { out, client } = await run([bad(0), submit()]);
    expect(client.callCount).toBe(0);
    const results = toolResultMessages(out.transcript)[0];
    expect(results?.kind === 'tool_results' && results.results[0]!.isError).toBe(true);
    const body = parse((results as { results: Array<{ content: string }> }).results[0]!.content);
    expect(body.error?.code).toBe('invalid_input');
    expect(body.error?.field).toBe('from');
    expect(body.error?.message).toContain('from:');
    expect(out.trace[0]!.calls[0]).toMatchObject({ decision: 'invalid', isError: true });
    expect(out.end.kind).toBe('submitted');
  });

  it('rejects unknown properties and a missing required field', async () => {
    const { out } = await run([step('Bad.', [call('a', 'search_logs', { ...LOGS, nope: 1 }), call('b', 'get_evidence', {})]), submit()]);
    const [a, b] = lastResults(out.transcript.slice(0, 3));
    expect(parse(a!.content).error?.code).toBe('invalid_input');
    expect(parse(b!.content).error?.field).toBe('id');
  });

  it('aborts after three consecutive invalid inputs and stops asking the driver', async () => {
    const { out, driver, client } = await run([bad(0), bad(1), bad(2), submit()]);
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'invalid_input' });
    expect(driver.calls).toBe(3);
    expect(client.callCount).toBe(0);
    expect(out.trace).toHaveLength(3);
    expect(driver.remaining).toBe(1);
  });

  it('does not abort on two invalid inputs, and a good call resets the count', async () => {
    const good = step('Good.', [call('g', 'search_logs', LOGS)]);
    const { out } = await run([bad(0), bad(1), good, bad(2), bad(3), submit()]);
    expect(out.end.kind).toBe('submitted');
  });

  it('counts each invalid call of a parallel step, and still answers every call', async () => {
    const { out, client } = await run([step('Bad.', [call('a', 'get_evidence', {}), call('b', 'get_evidence', {}), call('c', 'get_evidence', {})]), submit()]);
    expect(out.end).toMatchObject({ reason: 'invalid_input' });
    expect(lastResults(out.transcript).map((r) => r.callId)).toEqual(['a', 'b', 'c']);
    expect(client.callCount).toBe(0);
  });

  it('counts an invalid_input answer from the server too', async () => {
    const ask = (i: number) => step('Window.', [call(`w${i}`, 'search_logs', LOGS)]);
    const { out, client } = await run([ask(0), ask(1), ask(2), submit()], { script: { search_logs: err('invalid_input', 'window too long', 'to') } });
    expect(client.callCount).toBe(3);
    expect(out.trace.map((t) => t.calls[0]!.decision)).toEqual(['invalid', 'invalid', 'invalid']);
    expect(out.end).toMatchObject({ reason: 'invalid_input' });
  });

  it('an invalid terminal submission is returned with the failing field and the role can retry', async () => {
    const { out } = await run([step('Submit.', [call('s', 'submit_rca', { ...RCA, claims: [] })]), submit('s2')]);
    const first = out.trace[0]!.calls[0]!;
    expect(first.decision).toBe('invalid');
    const body = parse((toolResultMessages(out.transcript)[0] as { results: Array<{ content: string }> }).results[0]!.content);
    expect(body.error?.field).toBe('claims');
    expect(out.end.kind).toBe('submitted');
  });

  it('refuses a terminal call that shares its step with other calls, and runs the others', async () => {
    const { out, client } = await run([step('Both.', [call('a', 'search_logs', LOGS), call('s', 'submit_rca', RCA)]), submit('s2')]);
    expect(client.callCount).toBe(1);
    expect(out.trace[0]!.calls.map((c) => c.decision)).toEqual(['allowed', 'invalid']);
    expect(out.trace[0]!.calls[1]!.isError).toBe(true);
    expect(out.end.kind).toBe('submitted');
    expect(out.trace).toHaveLength(2);
  });
});

describe('loop: no submission', () => {
  it('gives exactly one nudge, then aborts no_submission', async () => {
    const { out, driver, client } = await run([step('Thinking.'), step('Still thinking.'), submit()]);
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'no_submission' });
    expect(driver.calls).toBe(2);
    expect(driver.remaining).toBe(1);
    expect(client.callCount).toBe(0);
    expect(out.trace.map((t) => t.seq)).toEqual([0, 1]);
    expect(out.nextSeq).toBe(2);
    const nudges = out.transcript.filter((m) => m.kind === 'user' && m.text === NUDGE_TEXT('submit_rca'));
    expect(nudges).toHaveLength(1);
    expect(driver.requests[1]!.transcript.at(-1)).toEqual({ kind: 'user', text: 'Finish by calling submit_rca.' });
  });

  it('accepts a submission after the nudge', async () => {
    const { out } = await run([step('Thinking.', [], 'Final answer in prose.'), submit()]);
    expect(out.end.kind).toBe('submitted');
    expect(out.trace[0]!.text).toBe('Final answer in prose.');
  });

  it('the nudge is spent once per run, not once per miss', async () => {
    const { out, driver } = await run([step('Thinking.'), step('Look.', [call('a', 'search_logs', LOGS)]), step('Thinking again.'), submit()]);
    expect(out.end).toMatchObject({ reason: 'no_submission' });
    expect(driver.calls).toBe(3);
  });

  it('names the reviewer terminal tool for the reviewer', async () => {
    const { out, driver } = await run([step('Thinking.'), step('Still.')], { role: 'reviewer' });
    expect(out.end).toMatchObject({ reason: 'no_submission' });
    expect(driver.requests[1]!.transcript.at(-1)).toEqual({ kind: 'user', text: NUDGE_TEXT('submit_review') });
  });

  it('a miss on the last allowed step is no_submission and no nudge is added', async () => {
    const { out } = await run([step('Look.', [call('a', 'search_logs', LOGS)]), step('Thinking.')], { limits: { orchestratorSteps: 2 } });
    expect(out.end).toMatchObject({ reason: 'no_submission' });
    expect(out.transcript.some((m) => m.kind === 'user' && m.text.startsWith('Finish by'))).toBe(false);
  });
});

describe('loop: role policy and denials', () => {
  it('denies submit_rca for the reviewer without validating or executing it', async () => {
    const { out, client } = await run([step('Wrong tool.', [call('a', 'submit_rca', { junk: true })]), step('Right tool.', [call('b', 'submit_review', REVIEW)])], { role: 'reviewer' });
    expect(client.callCount).toBe(0);
    expect(out.trace[0]!.calls[0]).toMatchObject({ name: 'submit_rca', decision: 'denied', isError: true });
    const denial = (toolResultMessages(out.transcript)[0] as { results: Array<{ content: string }> }).results[0]!;
    expect(parse(denial.content).error).toEqual({
      code: 'policy_denied',
      message: 'Policy: tool "submit_rca" is not available to reviewer',
    });
    expect(out.end.kind).toBe('submitted'); // the role went on and finished with its own tool
  });

  it('denies submit_review for the orchestrator', async () => {
    const { out } = await run([step('Wrong.', [call('a', 'submit_review', REVIEW)]), submit()]);
    expect(out.trace[0]!.calls[0]).toMatchObject({ decision: 'denied', isError: true });
    expect(out.end.kind).toBe('submitted');
    if (out.end.kind === 'submitted') expect((out.end.input as { claims: unknown[] }).claims).toHaveLength(3);
  });

  it('denies an unknown tool and records the denial', async () => {
    const { out, client } = await run([step('Odd.', [call('a', 'run_shell', { cmd: 'ls' })]), submit()]);
    expect(client.callCount).toBe(0);
    expect(out.trace[0]!.calls[0]).toMatchObject({ name: 'run_shell', input: { cmd: 'ls' }, decision: 'denied', isError: true });
    const r = lastResults(out.transcript.slice(0, 3))[0]!;
    expect(r.isError).toBe(true);
    expect(parse(r.content).error?.message).toContain('unknown tool "run_shell"');
  });

  it('denials do not count toward the invalid-input abort', async () => {
    const denied = (i: number) => step('Odd.', [call(`d${i}`, 'run_shell')]);
    const { out } = await run([denied(0), denied(1), denied(2), denied(3), submit()]);
    expect(out.end.kind).toBe('submitted');
  });

  it('traces a policy_denied body from the server as denied, and keeps it out of the ledger', async () => {
    const { out } = await run([step('Peek.', [call('a', 'query_rows', { table: 'drivers', columns: ['contact_ref'] })]), submit()], {
      script: { query_rows: err('policy_denied', 'Policy: column drivers.contact_ref is not queryable') },
    });
    expect(out.trace[0]!.calls[0]).toMatchObject({ decision: 'denied', isError: true });
    expect(out.ledger).toEqual([]);
    expect(out.end.kind).toBe('submitted');
  });

  it('turns a throwing client into a generic is_error result without its message', async () => {
    const { out } = await run([step('Look.', [call('a', 'search_logs', LOGS)]), submit()], {
      script: { search_logs: () => { throw new Error('boom at C:/secret/path'); } },
    });
    const r = (toolResultMessages(out.transcript)[0] as { results: Array<{ content: string; isError: boolean }> }).results[0]!;
    expect(r.isError).toBe(true);
    expect(r.content).not.toContain('secret');
    expect(parse(r.content).error?.code).toBe('internal');
    expect(out.end.kind).toBe('submitted');
  });
});

describe('loop: parallel calls', () => {
  it('executes in order and appends ONE tool_results message in call order', async () => {
    const { out, client, driver } = await run([
      step('Three.', [call('p1', 'search_logs', LOGS), call('p2', 'list_sources'), call('p3', 'search_logs', { ...LOGS, contains: 'zone' })]),
      submit(),
    ]);
    expect(client.log.map((c) => c.name)).toEqual(['search_logs', 'list_sources', 'search_logs']);
    const msgs = toolResultMessages(out.transcript);
    expect(msgs).toHaveLength(2); // one per step, not one per call
    expect(msgs[0]!.kind === 'tool_results' && msgs[0]!.results.map((r) => r.callId)).toEqual(['p1', 'p2', 'p3']);
    expect(out.transcript.map((m) => m.kind)).toEqual(['user', 'assistant', 'tool_results', 'assistant', 'tool_results']);
    // One onToolResults per step, with the same hashes the trace holds.
    expect(driver.toolResults).toHaveLength(2);
    expect(driver.toolResults[0]!.results.map((r) => r.callId)).toEqual(['p1', 'p2', 'p3']);
    expect(driver.toolResults[0]!.results.map((r) => r.hash)).toEqual(out.trace[0]!.calls.map((c) => c.resultHash));
    for (const c of out.trace[0]!.calls) expect(c.resultHash).toBe(hashResult((msgs[0] as { results: Array<{ callId: string; content: string }> }).results.find((r) => r.callId === c.id)!.content));
    expect(driver.toolResults[0]).toMatchObject({ seq: 0, role: 'orchestrator' });
  });

  it('mixes outcomes in one step: allowed, denied and invalid together', async () => {
    const { out } = await run([step('Mixed.', [call('a', 'search_logs', LOGS), call('b', 'nope'), call('c', 'get_evidence', {})]), submit()]);
    expect(out.trace[0]!.calls.map((c) => c.decision)).toEqual(['allowed', 'denied', 'invalid']);
    expect(lastResults(out.transcript.slice(0, 3)).map((r) => r.isError)).toEqual([false, true, true]);
  });

  it('rejects a step with duplicate call ids as malformed, without executing anything', async () => {
    const { out, client } = await run([step('Dup.', [call('a', 'search_logs', LOGS), call('a', 'list_sources')])]);
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'driver_error' });
    expect(client.callCount).toBe(0);
  });
});

describe('loop: driver errors never execute tools', () => {
  it.each(['refusal', 'max_tokens', 'schema_enforcement_failed'] as const)('%s ends the role as driver_error with no retry', async (kind) => {
    const { out, driver, client } = await run([{ error: new DriverError(kind, `model said ${kind}`, true) }, step('Look.', [call('a', 'search_logs', LOGS)])]);
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'driver_error' });
    expect(out.end.kind === 'aborted' && out.end.detail).toContain(kind);
    expect(driver.calls).toBe(1);
    expect(client.callCount).toBe(0);
    expect(out.trace).toEqual([]);
    expect(out.nextSeq).toBe(0);
  });

  it('retries a retryable transport error on the same seq and then succeeds', async () => {
    const t = () => ({ error: new DriverError('transport', 'reset', true) });
    const { out, driver } = await run([t(), t(), submit()]);
    expect(out.end.kind).toBe('submitted');
    expect(driver.requests.map((r) => r.seq)).toEqual([0, 0, 0]);
    expect(out.trace).toHaveLength(1);
    expect(out.nextSeq).toBe(1);
  });

  it('gives up after stepRetries retries', async () => {
    const t = () => ({ error: new DriverError('rate_limited', 'slow down', true) });
    const { out, driver, client } = await run([t(), t(), t(), submit()]);
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'driver_error' });
    expect(driver.calls).toBe(3); // 1 try + 2 retries
    expect(client.callCount).toBe(0);
  });

  it('does not retry a non-retryable transport error', async () => {
    const { out, driver } = await run([{ error: new DriverError('transport', 'bad key', false) }, submit()]);
    expect(out.end).toMatchObject({ reason: 'driver_error' });
    expect(driver.calls).toBe(1);
  });

  it('maps diverged_unrecoverable to its own end reason', async () => {
    const { out, driver } = await run([{ error: new DriverError('diverged_unrecoverable', 'no recorded step at seq 4') }]);
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'diverged_unrecoverable' });
    expect(driver.calls).toBe(1);
  });

  it('maps an unexpected exception from the driver to driver_error', async () => {
    const { out } = await run([{ error: new TypeError('oops') }]);
    expect(out.end).toMatchObject({ reason: 'driver_error' });
  });

  it('keeps the retry budget per step, not per run', async () => {
    const t = () => ({ error: new DriverError('transport', 'reset', true) });
    const { out } = await run([t(), t(), step('Look.', [call('a', 'search_logs', LOGS)]), t(), t(), submit()]);
    expect(out.end.kind).toBe('submitted');
  });

  it('a driver that throws in onToolResults ends the role without losing the trace', async () => {
    const driver: Driver = {
      name: 'replay',
      nextStep: async () => ({ step: step('Look.', [call('a', 'list_sources')]), usage: { inputTokens: 1, outputTokens: 1 } }),
      onToolResults: () => { throw new Error('hash book broken'); },
    };
    const out = await runRole({ role: 'orchestrator', phase: 'investigate', system: '', prompt: 'p', driver, client: createFakeClient({ list_sources: {} }), limits: LIMITS_REPLAY, startSeq: 0, deadlineMs: Date.now() + 5000 });
    expect(out.end).toMatchObject({ reason: 'driver_error' });
    expect(out.trace).toHaveLength(1);
  });
});

describe('loop: ledger', () => {
  const item = (id: string) => ({ id, text: `text of ${id}` });

  it('collects ids in first-seen order from the sources the contract names, once each', async () => {
    const script: FakeScript = {
      list_sources: { tables: [item('ROW-zones-Z9')] },
      search_logs: { items: [item('LOG-000002'), item('LOG-000001')], truncated: false },
      get_log_context: { items: [item('LOG-000001'), item('LOG-000003')] },
      get_metric: { points: [['14T0605', 1]], citable: [item('MET-a-20260314T0605')] },
      query_rows: { rows: [item('ROW-zones-Z3')], count: 5 },
      list_changes: { items: [item('DEP-0001')] },
      search_docs: { items: [item('DOC-x-1')] },
      get_evidence: { id: 'LOG-009999', text: 'x', kind: 'log', untrusted: true },
      check_claim: { citations: [{ evidence_id: 'LOG-777777' }] },
    };
    const names: Array<[string, unknown]> = [
      ['search_logs', LOGS],
      ['get_log_context', { id: 'LOG-000001' }],
      ['get_metric', { series: 'inventory_p95_ms', from: FROM, to: TO }],
      ['query_rows', { table: 'zones', columns: ['zone_id'] }],
      ['list_changes', LOGS],
      ['search_docs', { query: 'slot' }],
      ['get_evidence', { id: 'LOG-009999' }],
      ['check_claim', { label: 'likely', citations: [] }],
      ['list_sources', {}],
    ];
    const { out } = await run([step('All.', names.map(([n, i], k) => call(`c${k}`, n, i))), submit()], { script });
    expect(out.ledger).toEqual(['LOG-000002', 'LOG-000001', 'LOG-000003', 'MET-a-20260314T0605', 'ROW-zones-Z3', 'DEP-0001', 'DOC-x-1']);
  });

  it('does not add ids from counts, groups, metric points, errors, or invalid and denied calls', async () => {
    const script: FakeScript = {
      get_metric: { points: [['14T0605', 1]], stats: { min: 1 }, citable: [] },
      query_rows: { table: 'zones', count: 4, groups: [{ value: 'a', count: 4 }] },
      search_logs: err('invalid_input', 'bad window', 'to'),
    };
    const { out } = await run(
      [step('Many.', [call('a', 'get_metric', { series: 'inventory_p95_ms', from: FROM, to: TO }), call('b', 'query_rows', { table: 'zones', columns: ['zone_id'], count_only: true }), call('c', 'search_logs', LOGS), call('d', 'nope'), call('e', 'search_logs', {})]), submit()],
    );
    expect(out.ledger).toEqual([]);
  });

  it('survives a non-JSON result text', async () => {
    const { out } = await run([step('Look.', [call('a', 'search_logs', LOGS)]), submit()], { script: { search_logs: { isError: false, text: 'not json' } } });
    expect(out.ledger).toEqual([]);
    expect(out.end.kind).toBe('submitted');
  });

  it('is built per run: a second run starts empty', async () => {
    const script: FakeScript = { search_logs: { items: [item('LOG-000001')] } };
    const a = await run([step('Look.', [call('a', 'search_logs', LOGS)]), submit()], { script });
    const b = await run([submit()], { script, phase: 'revise', extra: { transcript: a.out.transcript } });
    expect(a.out.ledger).toEqual(['LOG-000001']);
    expect(b.out.ledger).toEqual([]);
  });
});
