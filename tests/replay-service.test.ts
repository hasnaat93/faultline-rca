import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_DROP_IDS, ReplayError, replayRunWith } from '@/agent/replay-service';
import { RecordingMetaSchema, type Recording } from '@/agent/recording';
import type { PipelineResult } from '@/agent/types';
import {
  FIXTURE_LABEL_TEXT,
  IDS,
  MINI_INCIDENT,
  SCRIPTED_RECORDING_PATH,
  buildScriptedRecording,
  makeMiniStore,
  miniReplayDeps,
  readScriptedRecording,
  recordingFromResult,
  runScriptedPipeline,
  scriptedDraft,
  scriptedEntries,
  scriptedRecordingJson,
  scriptedReview,
} from './helpers/make-scripted-recording';

// To rewrite the committed test recording after a deliberate change to the pipeline, the tools or
// the mini dataset: UPDATE_SCRIPTED_RECORDING=1 npx vitest run tests/replay-service.test.ts
if (process.env.UPDATE_SCRIPTED_RECORDING === '1') {
  writeFileSync(SCRIPTED_RECORDING_PATH, scriptedRecordingJson(await buildScriptedRecording()));
}

/** Everything a replay must reproduce, without the clock. */
const stable = (r: PipelineResult) => ({ ...r, totals: { ...r.totals, wallMs: 0 } });

describe('the committed test recording', () => {
  it('is labelled as a test fixture and passes the meta schema', () => {
    const rec = readScriptedRecording();
    expect(rec.meta.label).toBe(FIXTURE_LABEL_TEXT);
    expect(rec.meta.model).toBe('scripted-test-double');
    expect(() => RecordingMetaSchema.parse(rec.meta)).not.toThrow();
    expect(rec.meta.steps).toBe(rec.steps.length);
    expect(rec.steps.map((s) => s.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('is LF text with no home path or user name in it', () => {
    const text = readFileSync(SCRIPTED_RECORDING_PATH, 'utf8');
    expect(text).not.toContain('\r');
    expect(text.endsWith('\n')).toBe(true);
    expect(text).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\/|@[a-z0-9-]+\.[a-z]{2,}|sk-ant-/i);
  });

  it('is exactly what the pipeline produces today, so it cannot rot', async () => {
    const fresh = scriptedRecordingJson(await buildScriptedRecording());
    expect(readFileSync(SCRIPTED_RECORDING_PATH, 'utf8')).toBe(fresh);
  });

  it('records the terminal calls and every step of every role', () => {
    const rec = readScriptedRecording();
    const last = rec.steps.at(-1)!;
    expect(last.step.toolCalls.map((c) => c.name)).toEqual(['submit_rca']);
    expect(last.tool_results).toHaveLength(1);
    expect(last.tool_results[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.steps.map((s) => s.phase)).toEqual(['investigate', 'investigate', 'investigate', 'investigate', 'review', 'review', 'revise', 'revise']);
    expect(rec.draft).toEqual(scriptedDraft());
  });
});

describe('replayRunWith: unmodified dataset', () => {
  it('replays with zero divergence and reproduces every recorded fact', async () => {
    const rec = readScriptedRecording();
    const deps = miniReplayDeps({ R1: rec });
    const result = await replayRunWith(deps, 'R1');
    expect(result.diverged).toBeNull();
    expect(result.state).toBe('completed');
    expect(result.runId).toBe('R1');
    expect(result.trace.every((t) => !t.afterDivergence && t.calls.every((c) => !c.diverged))).toBe(true);
    expect(result.draft).toEqual(rec.draft);
    expect(result.review).toEqual(rec.review);
    expect(result.revised).toEqual(rec.revised);
    expect(result.final).toEqual(rec.final);
    expect(result.check).toEqual(rec.check_report);
    expect(result.objections).toEqual(rec.objections);
    expect(result.ledgers).toEqual(rec.ledgers);
    // Terminal calls are covered: the hashes in the trace equal the recorded ones, step by step.
    expect(result.trace.map((t) => t.calls.map((c) => [c.id, c.resultHash]))).toEqual(rec.steps.map((s) => s.tool_results.map((r) => [r.call_id, r.hash])));
  });

  it('closes its client, leaves the recording untouched and is repeatable', async () => {
    const rec = readScriptedRecording();
    const before = structuredClone(rec);
    const deps = miniReplayDeps({ R1: rec });
    const a = await replayRunWith(deps, 'R1');
    const b = await replayRunWith(deps, 'R1');
    expect(rec).toEqual(before);
    expect(deps.clients).toHaveLength(2);
    expect(deps.clients.every((c) => c.closed)).toBe(true);
    expect(stable(a)).toEqual(stable(b));
  });

  it('replays against real tools: the call counter moves and tools ran for every non-terminal call', async () => {
    const deps = miniReplayDeps({ R1: readScriptedRecording() });
    const result = await replayRunWith(deps, 'R1');
    expect(deps.clients[0]!.callCount).toBe(result.totals.toolCalls);
    expect(result.totals.toolCalls).toBe(9);
  });
});

describe('replayRunWith: a dropped id', () => {
  it('reports the divergence at the step whose tool result changed, keeps going and re-checks', async () => {
    const rec = readScriptedRecording();
    const before = structuredClone(rec);
    const result = await replayRunWith(miniReplayDeps({ R1: rec }), 'R1', { drop: [IDS.metric] });
    expect(result.state).toBe('completed'); // diverged, but the run continues
    expect(result.diverged).toMatchObject({ seq: 1, role: 'orchestrator', tool: 'get_metric' });
    expect(result.diverged!.expectedHash).not.toBe(result.diverged!.actualHash);
    expect(result.trace.map((t) => !!t.afterDivergence)).toEqual([false, true, true, true, true, true, true, true]);
    expect(result.trace[1]!.calls.map((c) => [c.name, !!c.diverged])).toEqual([
      ['search_logs', false],
      ['query_rows', false],
      ['get_metric', true],
    ]);
    // The checker re-checks with the real store: the dropped metric point is gone, so its claim goes.
    const c4 = result.final!.claims.find((c) => c.id === 'C4')!;
    expect(c4.citations[0]!.status).toBe('unknown_id');
    expect(c4.label).toBe('removed');
    // What was not dropped is unchanged.
    expect(result.final!.claims.find((c) => c.id === 'C1')!.label).toBe('confirmed');
    expect(rec).toEqual(before);
  });

  it('removes the primary cause when both its supports are dropped: dependents are capped and the outcome flips', async () => {
    const result = await replayRunWith(miniReplayDeps({ R1: readScriptedRecording() }), 'R1', { drop: [IDS.log, IDS.zoneRow] });
    // list_sources counts change at step 0 as soon as a log line goes; the reported divergence is the first search that read it.
    expect(result.diverged).toMatchObject({ seq: 1, tool: 'search_logs' });
    const c1 = result.final!.claims.find((c) => c.id === 'C1')!;
    expect(c1.label).toBe('removed');
    expect(c1.citations.map((c) => c.status)).toEqual(['unknown_id', 'unknown_id']);
    expect(result.final!.claims.find((c) => c.id === 'C2')!.label).toBe('unverified');
    expect(result.final!.outcome).toBe('insufficient_evidence');
    expect(result.check!.outcome_flip).toEqual({ from: 'root_cause_found', to: 'insufficient_evidence' });
    expect(result.revised!.outcome).toBe('root_cause_found'); // what the model said is kept as recorded
  });

  it('downgrades, not removes, a confirmed claim that loses one of two supports', async () => {
    const result = await replayRunWith(miniReplayDeps({ R1: readScriptedRecording() }), 'R1', { drop: [IDS.zoneRow] });
    expect(result.diverged).not.toBeNull();
    const c1 = result.final!.claims.find((c) => c.id === 'C1')!;
    expect(c1.given_label).toBe('confirmed');
    expect(c1.label).toBe('likely');
    expect(c1.status).toBe('downgraded');
    expect(result.final!.outcome).toBe('root_cause_found');
  });

  it('a drop of an id nothing cites or reads still leaves zero divergence only if no tool result changes', async () => {
    const result = await replayRunWith(miniReplayDeps({ R1: readScriptedRecording() }), 'R1', { drop: ['LOG-999999'] });
    expect(result.diverged).toBeNull();
  });
});

describe('replayRunWith: caller mistakes', () => {
  it('rejects unknown run ids, including names inherited from Object.prototype', async () => {
    const deps = miniReplayDeps({ R1: readScriptedRecording() });
    for (const id of ['R9', 'constructor', '__proto__', 'toString', '']) {
      await expect(replayRunWith(deps, id)).rejects.toMatchObject({ name: 'ReplayError', code: 'unknown_run' });
    }
    expect(deps.clients).toHaveLength(0);
  });

  it('allows ten dropped ids and refuses eleven before it builds anything', async () => {
    const deps = miniReplayDeps({ R1: readScriptedRecording() });
    const ids = Array.from({ length: MAX_DROP_IDS + 1 }, (_, i) => `LOG-9999${String(i).padStart(2, '0')}`);
    await expect(replayRunWith(deps, 'R1', { drop: ids })).rejects.toMatchObject({ code: 'too_many_drops' });
    expect(deps.clients).toHaveLength(0);
    await expect(replayRunWith(deps, 'R1', { drop: ids.slice(0, MAX_DROP_IDS) })).resolves.toMatchObject({ state: 'completed' });
    // The same id twice counts once.
    await expect(replayRunWith(deps, 'R1', { drop: Array(12).fill('LOG-999999') })).resolves.toMatchObject({ state: 'completed' });
  });

  it('refuses malformed drop ids', async () => {
    const deps = miniReplayDeps({ R1: readScriptedRecording() });
    for (const bad of ['', 'x'.repeat(81), 5 as unknown as string]) {
      await expect(replayRunWith(deps, 'R1', { drop: [bad] })).rejects.toBeInstanceOf(ReplayError);
    }
  });

  it('refuses a recording whose incident is not bundled', async () => {
    const rec = readScriptedRecording();
    rec.incident.id = 'INC-0000';
    await expect(replayRunWith(miniReplayDeps({ R1: rec }), 'R1')).rejects.toMatchObject({ code: 'unknown_incident' });
  });

  it('closes the client even when the pipeline throws', async () => {
    const rec = readScriptedRecording();
    rec.meta.mode = 'review-fixture'; // no fixture_draft: the pipeline refuses to start
    const deps = miniReplayDeps({ R1: rec });
    await expect(replayRunWith(deps, 'R1')).rejects.toThrow(/fixtureDraft/);
    expect(deps.clients[0]!.closed).toBe(true);
  });

  it('uses the store the caller builds, with the dropped ids', async () => {
    const seen: string[][] = [];
    const deps = miniReplayDeps({ R1: readScriptedRecording() }, {
      createStore: (ids) => {
        seen.push([...ids]);
        return makeMiniStore(ids);
      },
    });
    await replayRunWith(deps, 'R1', { drop: [IDS.metric] });
    await replayRunWith(deps, 'R1');
    expect(seen).toEqual([[IDS.metric], []]);
  });
});

describe('replayRunWith: a review-fixture recording', () => {
  it('replays the reviewer on the fixture draft with zero divergence', async () => {
    const fixtureDraft = scriptedDraft();
    const entries = scriptedEntries().slice(4, 6);
    const { result } = await runScriptedPipeline({ mode: 'review-fixture', fixtureDraft, entries });
    expect(result.state).toBe('completed');
    const rec: Recording = recordingFromResult(result, MINI_INCIDENT, fixtureDraft);
    expect(rec.meta.mode).toBe('review-fixture');
    expect(rec.steps.map((s) => s.seq)).toEqual([0, 1]);
    expect(rec.review).toEqual(scriptedReview());

    const replayed = await replayRunWith(miniReplayDeps({ R1: rec }), 'R1');
    expect(replayed.diverged).toBeNull();
    expect(replayed.mode).toBe('review-fixture');
    expect(replayed.check?.ledger_kind).toBe('fixture');
    expect(replayed.revised).toBeNull();
    expect(replayed.final).toEqual(result.final);
    expect(replayed.ledgers).toEqual(result.ledgers);
  });
});
