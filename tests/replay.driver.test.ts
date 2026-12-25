import { describe, expect, it } from 'vitest';
import { runRole, type RoleRunOutput } from '@/agent/loop';
import { createReplayDriver, isDivergenceReporter } from '@/agent/drivers/replay';
import { LIMITS_REPLAY } from '@/agent/limits';
import type { RecordedStep, Recording } from '@/agent/recording';
import { DriverError, type Role, type Step, type TraceStep } from '@/agent/types';
import { call, createScriptedDriver, step } from './helpers/scripted-driver';
import { createFakeClient, type FakeScript } from './helpers/fake-client';

const FROM = '2026-03-14T06:00:00Z';
const TO = '2026-03-14T07:00:00Z';
const RCA = {
  outcome: 'insufficient_evidence',
  summary: 'Not enough evidence.',
  claims: ['C1', 'C2', 'C3'].map((id) => ({ id, text: `Claim ${id}.`, role: 'fact', label: 'unverified', citations: [] })),
};
const REVIEW = { verdict: 'approve', objections: [], checked: ['C1'] };

const item = (id: string) => ({ id, text: `text of ${id}` });
const BASE: FakeScript = {
  search_logs: (a) => ({ items: [item('LOG-000001')], echo: (a as { contains?: string }).contains ?? null }),
  list_sources: { tables: ['zones'] },
  get_evidence: { id: 'LOG-000001', text: 'x', kind: 'log', untrusted: true },
};

/** Orchestrator: seq 0 one call, seq 1 two parallel calls, seq 2 submit. Reviewer: seq 3 one call, seq 4 submit. */
const ORCH: Step[] = [
  step('Look.', [call('a', 'search_logs', { from: FROM, to: TO })]),
  step('Two.', [call('b', 'list_sources'), call('c', 'search_logs', { from: FROM, to: TO, contains: 'zone' })]),
  step('Submit.', [call('d', 'submit_rca', RCA)]),
];
const REV: Step[] = [step('Check.', [call('e', 'get_evidence', { id: 'LOG-000001' })]), step('Submit.', [call('f', 'submit_review', REVIEW)])];

interface Pair {
  orch: RoleRunOutput;
  rev: RoleRunOutput;
}

/** Test fixture only: this is NOT a recording and is never saved. It builds one from a scripted run of the real loop. */
async function runBoth(driverFor: (role: Role) => ReturnType<typeof createScriptedDriver> | ReturnType<typeof createReplayDriver>, script: FakeScript): Promise<Pair> {
  const common = { system: '', limits: LIMITS_REPLAY, deadlineMs: Date.now() + 60_000 };
  const orch = await runRole({ ...common, role: 'orchestrator', phase: 'investigate', prompt: 'p', driver: driverFor('orchestrator'), client: createFakeClient(script, { role: 'orchestrator' }), startSeq: 0 });
  const rev = await runRole({ ...common, role: 'reviewer', phase: 'review', prompt: 'p', driver: driverFor('reviewer'), client: createFakeClient(script, { role: 'reviewer' }), startSeq: orch.nextSeq });
  return { orch, rev };
}

function recordingFrom(trace: TraceStep[]): Recording {
  const steps: RecordedStep[] = trace.map((t) => ({
    seq: t.seq,
    role: t.role,
    phase: t.phase,
    step: { note: t.note, toolCalls: t.calls.map((c) => ({ id: c.id, name: c.name, input: c.input })) },
    usage: t.usage,
    tool_results: t.calls.map((c) => ({ call_id: c.id, name: c.name, hash: c.resultHash, chars: c.resultChars, is_error: c.isError })),
  }));
  return { meta: {} as Recording['meta'], incident: { id: 'INC-TEST', title: 't', reporter_message: 'm' }, steps, draft: null, review: null, revised: null, final: null, check_report: null, objections: [], ledgers: { orchestrator: [], reviewer: [] }, state: 'completed' } as Recording;
}

async function makeRecording(): Promise<Recording> {
  const scripted = { orchestrator: createScriptedDriver(ORCH.map((s, i) => ({ step: s, usage: { inputTokens: 10 + i, outputTokens: 2, costUsd: 0.5 } }))), reviewer: createScriptedDriver(REV) };
  const { orch, rev } = await runBoth((r) => scripted[r], BASE);
  expect(orch.end.kind).toBe('submitted');
  expect(rev.end.kind).toBe('submitted');
  return recordingFrom([...orch.trace, ...rev.trace]);
}

describe('replay driver', () => {
  it('replays a whole two-role run with zero divergence, flags nothing, and returns usage as recorded', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    expect(driver.name).toBe('replay');
    const { orch, rev } = await runBoth(() => driver, BASE);
    expect(orch.end.kind).toBe('submitted');
    expect(rev.end.kind).toBe('submitted');
    expect(driver.divergence).toBeNull();
    expect([...orch.trace, ...rev.trace].map((t) => t.seq)).toEqual([0, 1, 2, 3, 4]);
    for (const t of [...orch.trace, ...rev.trace]) {
      expect(t.afterDivergence).toBeUndefined();
      expect(t.calls.every((c) => c.diverged === undefined)).toBe(true);
    }
    expect(orch.trace[1]!.usage).toEqual({ inputTokens: 11, outputTokens: 2, costUsd: 0.5 });
    expect(orch.usage.costUsd).toBeCloseTo(1.5);
    // The replayed run is the recorded run: same calls, same hashes.
    expect(orch.trace.map((t) => t.calls.map((c) => c.resultHash))).toEqual(rec.steps.slice(0, 3).map((s) => s.tool_results.map((r) => r.hash)));
  });

  it('reports the first divergence at the right seq, flags that call and every later step, and keeps going', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    // Same tools, but search_logs with `contains` now answers differently (seq 1, call "c").
    const changed: FakeScript = { ...BASE, search_logs: (a) => ((a as { contains?: string }).contains ? { items: [], echo: 'changed' } : { items: [item('LOG-000001')], echo: null }) };
    const { orch, rev } = await runBoth(() => driver, changed);
    expect(orch.end.kind).toBe('submitted'); // replay continues
    expect(rev.end.kind).toBe('submitted');
    const d = driver.divergence!;
    expect(d).toMatchObject({ seq: 1, role: 'orchestrator', tool: 'search_logs' });
    expect(d.expectedHash).toBe(rec.steps[1]!.tool_results[1]!.hash);
    expect(d.actualHash).toBe(orch.trace[1]!.calls[1]!.resultHash);
    expect(d.expectedHash).not.toBe(d.actualHash);
    // Flags: step 0 clean; step 1 is the diverging step; later steps and the reviewer's too.
    const all = [...orch.trace, ...rev.trace];
    expect(all.map((t) => t.afterDivergence === true)).toEqual([false, true, true, true, true]);
    expect(orch.trace[1]!.calls.map((c) => c.diverged === true)).toEqual([false, true]);
    expect(all.filter((t, i) => i !== 1).every((t) => t.calls.every((c) => c.diverged === undefined))).toBe(true);
    expect(driver.afterDivergence(0)).toBe(false);
    expect(driver.afterDivergence(1)).toBe(true);
    expect(driver.afterDivergence(99)).toBe(true);
    expect(driver.isCallDiverged(1, 'c')).toBe(true);
    expect(driver.isCallDiverged(1, 'b')).toBe(false);
  });

  it('keeps the FIRST divergence when later results differ too, and still flags each differing call', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    const everythingChanged: FakeScript = { search_logs: { items: [], note: 'x' }, list_sources: { tables: [] }, get_evidence: { id: 'LOG-000001', text: 'other', kind: 'log', untrusted: true } };
    await runBoth(() => driver, everythingChanged);
    expect(driver.divergence).toMatchObject({ seq: 0, tool: 'search_logs' });
    expect(driver.isCallDiverged(0, 'a')).toBe(true);
    expect(driver.isCallDiverged(1, 'b')).toBe(true);
    expect(driver.isCallDiverged(1, 'c')).toBe(true);
    expect(driver.isCallDiverged(3, 'e')).toBe(true);
    // The terminal acknowledgements are loop-authored and identical, so they match.
    expect(driver.isCallDiverged(2, 'd')).toBe(false);
  });

  it('reports the first changed result that is not the list_sources counts, and still flags the counts call', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    // list_sources (seq 1, call "b") differs first, as it does for any dropped row; the reviewer's get_evidence (seq 3) differs later.
    const changed: FakeScript = { ...BASE, list_sources: { tables: [] }, get_evidence: { id: 'LOG-000001', text: 'other', kind: 'log', untrusted: true } };
    const { orch, rev } = await runBoth(() => driver, changed);
    expect(driver.divergence).toMatchObject({ seq: 3, role: 'reviewer', tool: 'get_evidence' });
    expect(driver.isCallDiverged(1, 'b')).toBe(true);
    expect(orch.trace[1]!.calls.map((c) => c.diverged === true)).toEqual([true, false]);
    expect([...orch.trace, ...rev.trace].map((t) => t.afterDivergence === true)).toEqual([false, false, false, true, true]);
  });

  it('reports list_sources as the divergence when it is the only call that differs', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    const { orch, rev } = await runBoth(() => driver, { ...BASE, list_sources: { tables: [] } });
    expect(driver.divergence).toMatchObject({ seq: 1, tool: 'list_sources' });
    expect(orch.trace[1]!.calls[0]!.diverged).toBe(true);
    expect([...orch.trace, ...rev.trace].every((t) => t.afterDivergence === undefined || t.afterDivergence === false)).toBe(true);
  });

  it('a dropped evidence item that changes a result is a divergence at that step', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    const dropped: FakeScript = { ...BASE, search_logs: () => ({ items: [], echo: null }) };
    const { orch } = await runBoth(() => driver, dropped);
    expect(orch.end.kind).toBe('submitted');
    expect(driver.divergence?.seq).toBe(0);
    expect(orch.trace[0]!.afterDivergence).toBe(true);
    expect(orch.trace[0]!.calls[0]!.diverged).toBe(true);
  });

  it('throws diverged_unrecoverable for a missing step, and the loop ends the role with that reason', async () => {
    const rec = await makeRecording();
    rec.steps = rec.steps.filter((s) => s.seq !== 1);
    const driver = createReplayDriver(rec);
    await expect(driver.nextStep({ role: 'orchestrator', phase: 'investigate', seq: 1, system: '', transcript: [], tools: [] })).rejects.toMatchObject({ name: 'DriverError', kind: 'diverged_unrecoverable' });
    const { orch } = await runBoth(() => createReplayDriver(rec), BASE);
    expect(orch.end).toMatchObject({ kind: 'aborted', reason: 'diverged_unrecoverable' });
    expect(orch.trace.map((t) => t.seq)).toEqual([0]); // step 0 ran, step 1 was missing
  });

  it('throws diverged_unrecoverable when the role does not match the recorded role', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    const asked = { role: 'reviewer' as const, phase: 'review' as const, seq: 0, system: '', transcript: [], tools: [] };
    const e = await driver.nextStep(asked).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(DriverError);
    expect((e as DriverError).kind).toBe('diverged_unrecoverable');
    expect((e as DriverError).retryable).toBe(false);
    expect((e as DriverError).message).toContain('orchestrator');
    // Through the loop: a reviewer asked for seq 0 ends the role as diverged_unrecoverable and executes nothing.
    const client = createFakeClient(BASE, { role: 'reviewer' });
    const out = await runRole({ role: 'reviewer', phase: 'review', system: '', prompt: 'p', driver: createReplayDriver(rec), client, limits: LIMITS_REPLAY, startSeq: 0, deadlineMs: Date.now() + 5000 });
    expect(out.end).toMatchObject({ kind: 'aborted', reason: 'diverged_unrecoverable' });
    expect(client.callCount).toBe(0);
  });

  it('throws when the phase does not match', async () => {
    const rec = await makeRecording();
    const driver = createReplayDriver(rec);
    await expect(driver.nextStep({ role: 'orchestrator', phase: 'revise', seq: 0, system: '', transcript: [], tools: [] })).rejects.toMatchObject({ kind: 'diverged_unrecoverable' });
  });

  it('never hands out the recording itself: mutating a returned step leaves the recording intact', async () => {
    const rec = await makeRecording();
    const frozenCopy = structuredClone(rec);
    const driver = createReplayDriver(rec);
    const req = { role: 'orchestrator' as const, phase: 'investigate' as const, seq: 0, system: '', transcript: [], tools: [] };
    const a = await driver.nextStep(req);
    a.step.note = 'tampered';
    a.step.toolCalls[0]!.name = 'tampered';
    a.usage.inputTokens = -1;
    const b = await driver.nextStep(req);
    expect(b.step.note).toBe('Look.');
    expect(b.step.toolCalls[0]!.name).toBe('search_logs');
    expect(b.usage.inputTokens).toBe(10);
    expect(rec).toEqual(frozenCopy);
  });

  it('compares by call id, so an extra or a missing result is a divergence', () => {
    const rec = recordingFrom([]);
    rec.steps = [{ seq: 0, role: 'orchestrator', phase: 'investigate', step: step('x'), usage: { inputTokens: 1, outputTokens: 1 }, tool_results: [{ call_id: 'a', name: 'list_sources', hash: 'h1', chars: 1, is_error: false }, { call_id: 'b', name: 'list_sources', hash: 'h2', chars: 1, is_error: false }] }];
    const rec2 = structuredClone(rec);
    const missing = createReplayDriver(rec);
    missing.onToolResults!(0, 'orchestrator', [{ callId: 'a', name: 'list_sources', hash: 'h1', chars: 1, isError: false }]);
    expect(missing.divergence).toMatchObject({ seq: 0, tool: 'list_sources', expectedHash: 'h2', actualHash: '' });
    expect(missing.isCallDiverged(0, 'b')).toBe(true);
    expect(missing.isCallDiverged(0, 'a')).toBe(false);
    const extra = createReplayDriver(rec2);
    extra.onToolResults!(0, 'orchestrator', [
      { callId: 'a', name: 'list_sources', hash: 'h1', chars: 1, isError: false },
      { callId: 'b', name: 'list_sources', hash: 'h2', chars: 1, isError: false },
      { callId: 'z', name: 'search_logs', hash: 'h9', chars: 1, isError: false },
    ]);
    expect(extra.divergence).toMatchObject({ tool: 'search_logs', expectedHash: '', actualHash: 'h9' });
  });

  it('refuses a recording with two steps at one seq', () => {
    const rec = recordingFrom([]);
    const s: RecordedStep = { seq: 0, role: 'orchestrator', phase: 'investigate', step: step('x'), usage: { inputTokens: 1, outputTokens: 1 }, tool_results: [] };
    rec.steps = [s, s];
    expect(() => createReplayDriver(rec)).toThrow(/two steps with seq 0/);
  });

  it('is recognised by the loop as a divergence reporter, and a plain driver is not', () => {
    expect(isDivergenceReporter(createReplayDriver(recordingFrom([])))).toBe(true);
    expect(isDivergenceReporter(createScriptedDriver([]))).toBe(false);
  });
});
