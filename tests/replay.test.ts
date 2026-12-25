import { beforeAll, describe, expect, it } from 'vitest';
import { RECORDINGS } from '@rec';
import { replayRunWith, type ReplayDeps } from '@/agent/replay-service';
import { RUN_IDS, type Recording, type RunId } from '@/agent/recording';
import type { PipelineResult } from '@/agent/types';
import { TERMINAL_TOOL_NAMES } from '@/contract/registry';
import type { IncidentReport } from '@/data/schema';
import { getDataset, getStore } from '@/data/load';
import { datasetHash } from '@/data/serialize';
import { createStore } from '@/data/store';
import { connectInProcess } from '@/mcp/client';
import { getTaint } from '@/tools/injection-scan';
import { replayRun } from '@/app/api/_lib/replay-wiring';
import incidents from '../data/incidents.json';

/**
 * AC13 over the five committed recordings. Each replays through the real replay service: the real
 * store, a real MCP client in process, the real policy and the real checker. Only the model's
 * decisions come from the file.
 *
 * The step where a drop must be noticed is worked out here without the replay driver: every
 * recorded tool call is run again, in recorded order, on the unmodified store and on a store with
 * the id removed, and the first step whose result text differs is the expected one.
 */

const TERMINAL = new Set<string>(TERMINAL_TOOL_NAMES);
const ids = [...RUN_IDS];

function rec(id: RunId): Recording {
  const r = RECORDINGS[id];
  if (!r) throw new Error(`recording ${id} is missing`);
  return r;
}

const snapshot = (id: RunId): string => JSON.stringify(rec(id));

/** The same pieces the hosted route uses, but with a recordings map the test can change. */
function depsFor(recordings: Record<string, Recording>): ReplayDeps {
  const hash = datasetHash(getDataset());
  return {
    recordings,
    incidents: incidents as unknown as IncidentReport[],
    createStore: (dropIds) => (dropIds.size === 0 ? getStore() : createStore(getDataset(), { dropIds, datasetHash: hash })),
    connect: (store) => connectInProcess(store),
    taint: getTaint,
  };
}

/**
 * The first recorded step where a real tool result differs between the unmodified store and a store
 * with `dropIds` removed: the step where the replay must report the difference. Every call is run
 * again in recorded order on both stores, so this does not use the replay driver or its hashes.
 * The list_sources counts change for any dropped row, so they only count when nothing else changes.
 */
async function firstDifferingStep(r: Recording, dropIds: string[]): Promise<{ seq: number; role: string; tool: string } | null> {
  const clean = await connectInProcess(getStore());
  const dropped = await connectInProcess(createStore(getDataset(), { dropIds: new Set(dropIds), datasetHash: datasetHash(getDataset()) }));
  try {
    let counts: { seq: number; role: string; tool: string } | null = null;
    for (const s of [...r.steps].sort((a, b) => a.seq - b.seq)) {
      for (const call of s.step.toolCalls) {
        if (TERMINAL.has(call.name)) continue;
        const [a, b] = [await clean.callTool(call.name, call.input), await dropped.callTool(call.name, call.input)];
        if (a.text === b.text) continue;
        if (call.name === 'list_sources') counts ??= { seq: s.seq, role: s.role, tool: call.name };
        else return { seq: s.seq, role: s.role, tool: call.name };
      }
    }
    return counts;
  } finally {
    await clean.close();
    await dropped.close();
  }
}

/** Claims that depend on `claimId`, directly or through other claims. */
function dependents(claims: ReadonlyArray<{ id: string; depends_on?: string[] }>, claimId: string): Set<string> {
  const out = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of claims) {
      if (out.has(c.id)) continue;
      if ((c.depends_on ?? []).some((d) => d === claimId || out.has(d))) {
        out.add(c.id);
        grew = true;
      }
    }
  }
  return out;
}

const RANK: Record<string, number> = { removed: -1, unverified: 0, likely: 1, confirmed: 2 };

/** A confirmed claim with exactly two citations, the first of a non-metric id the orchestrator read. */
function pickDownGrade(r: Recording): { claimId: string; evidenceId: string } {
  const ledger = new Set(r.ledgers.orchestrator);
  for (const c of r.final?.claims ?? []) {
    if (c.label !== 'confirmed' || c.citations.length !== 2) continue;
    const cite = c.citations.find((x) => !x.evidence_id.startsWith('MET-') && ledger.has(x.evidence_id));
    if (cite) return { claimId: c.id, evidenceId: cite.evidence_id };
  }
  throw new Error(`${r.meta.run_id}: no confirmed two-citation claim to drop one id from`);
}

/** The first metric point a claim cites that the orchestrator read. */
function pickMetric(r: Recording): { claimId: string; evidenceId: string } {
  const ledger = new Set(r.ledgers.orchestrator);
  for (const c of r.final?.claims ?? []) {
    const cite = c.citations.find((x) => x.evidence_id.startsWith('MET-') && ledger.has(x.evidence_id));
    if (cite) return { claimId: c.id, evidenceId: cite.evidence_id };
  }
  throw new Error(`${r.meta.run_id}: no metric citation`);
}

/** A claim that others depend on (else the first claim), with all its ids: the ones to drop to remove it. */
function pickRemoval(r: Recording): { claimId: string; evidenceIds: string[] } {
  const claims = r.final?.claims ?? [];
  const target = claims.find((c) => dependents(claims, c.id).size > 0 && c.citations.length <= 4) ?? claims.find((c) => c.citations.length <= 4);
  if (!target) throw new Error(`${r.meta.run_id}: no claim to remove`);
  return { claimId: target.id, evidenceIds: [...new Set(target.citations.map((c) => c.evidence_id))] };
}

describe('every recording replays with zero divergence on the unmodified dataset', () => {
  for (const id of ids) {
    it(`${id}: no divergence, and the result equals what the recording stored`, async () => {
      const r = rec(id);
      const before = snapshot(id);
      const out: PipelineResult = await replayRun(id, { drop: [] });

      expect(out.diverged, `${id} diverged`).toBeNull();
      expect(out.state).toBe(r.state);
      expect(out.abort).toBeUndefined();
      expect(out.mode).toBe(r.meta.mode);
      expect(out.incidentId).toBe(r.incident.id);

      expect(out.draft).toEqual(r.draft);
      expect(out.review).toEqual(r.review);
      expect(out.revised).toEqual(r.revised);
      expect(out.final).toEqual(r.final);
      expect(out.check).toEqual(r.check_report);
      expect(out.objections).toEqual(r.objections);
      expect(out.objections.map((o) => `${o.id}:${o.status}`)).toEqual(r.objections.map((o) => `${o.id}:${o.status}`));
      expect(out.ledgers).toEqual(r.ledgers);

      // Step by step: same order, same roles, and every call's result hash is the recorded one.
      expect(out.trace.map((s) => `${s.seq}:${s.role}:${s.phase}`)).toEqual(r.steps.map((s) => `${s.seq}:${s.role}:${s.phase}`));
      for (const [i, s] of out.trace.entries()) {
        const recorded = r.steps[i]!;
        expect(s.afterDivergence ?? false, `${id} step ${s.seq}`).toBe(false);
        for (const c of s.calls) {
          expect(c.diverged ?? false).toBe(false);
          const want = recorded.tool_results.find((t) => t.call_id === c.id);
          if (want) {
            expect(c.resultHash, `${id} ${c.name}`).toBe(want.hash);
            expect(c.resultChars).toBe(want.chars);
            expect(c.isError).toBe(want.is_error);
          }
        }
      }
      expect(out.totals.steps).toBe(r.meta.steps);
      // The replay is not a measurement: usage is the recorded usage, not a new cost.
      expect(out.totals.costUsd).toBeCloseTo(r.steps.reduce((sum, s) => sum + (s.usage.costUsd ?? 0), 0), 6);

      expect(snapshot(id), 'replay changed the shared recording').toBe(before);
    }, 60_000);
  }
});

/** What a dropped id changes in the real tool results, then in the replay, then in the checker. */
function describeDrop(title: string, pickFn: (r: Recording) => { claimId: string; evidenceId: string }, expectDowngrade: boolean): void {
  describe(title, () => {
    for (const id of ids) {
      describe(id, () => {
        const r = rec(id);
        const pick = pickFn(r);
        let out: PipelineResult;
        let oracle: Awaited<ReturnType<typeof firstDifferingStep>>;

        beforeAll(async () => {
          oracle = await firstDifferingStep(r, [pick.evidenceId]);
          out = await replayRun(id, { drop: [pick.evidenceId] });
        }, 60_000);

        it('the dropped id is one the orchestrator ledger holds and a claim cites, and a recorded step is affected by it', () => {
          expect(r.ledgers.orchestrator).toContain(pick.evidenceId);
          expect(r.final?.claims.find((c) => c.id === pick.claimId)?.citations.map((c) => c.evidence_id)).toContain(pick.evidenceId);
          expect(oracle, `${id}: no recorded tool result changes without ${pick.evidenceId}`).not.toBeNull();
        });

        it('reports diverged at the first step whose result changed, and keeps going to the end', () => {
          expect(out.diverged).not.toBeNull();
          expect(out.diverged?.seq).toBe(oracle?.seq);
          expect(out.diverged?.role).toBe(oracle?.role);
          expect(out.diverged?.tool).toBe(oracle?.tool);
          expect(out.diverged?.expectedHash).not.toBe(out.diverged?.actualHash);
          expect(out.state).toBe('completed');
          expect(out.trace.length).toBe(r.steps.length);
        });

        it('flags the diverged call, that step and every later step, and no earlier one', () => {
          const seq = out.diverged?.seq ?? -1;
          for (const s of out.trace) {
            expect(s.afterDivergence ?? false, `step ${s.seq}`).toBe(s.seq >= seq);
            // Before the reported step only the list_sources counts may differ (they change for any dropped row).
            if (s.seq < seq) expect(s.calls.filter((c) => c.diverged).every((c) => c.name === 'list_sources')).toBe(true);
          }
          const step = out.trace.find((s) => s.seq === seq);
          expect(step?.calls.some((c) => c.diverged && c.name === out.diverged?.tool)).toBe(true);
        });

        it('the checker sees the dropped id as unknown', () => {
          const claim = out.final?.claims.find((c) => c.id === pick.claimId);
          expect(claim?.citations.find((c) => c.evidence_id === pick.evidenceId)?.status).toBe('unknown_id');
          // The recording itself had nothing downgraded: any change comes from the drop alone.
          expect(r.check_report?.counts.downgraded).toBe(0);
        });

        if (expectDowngrade) {
          it('the claim that lost one of its two supports is downgraded, and what depends on it is never stronger', () => {
            const claims = out.final?.claims ?? [];
            const claim = claims.find((c) => c.id === pick.claimId);
            expect(claim?.given_label).toBe('confirmed');
            expect(claim?.label).toBe('likely');
            expect(claim?.status).toBe('downgraded');
            expect(claim?.history.at(-1)).toMatchObject({ actor: 'checker', rule: 'confirmed_needs_two_kinds' });
            expect(out.check?.counts.downgraded).toBeGreaterThanOrEqual(1);
            expect(out.check?.rules.confirmed_needs_two_kinds ?? 0).toBeGreaterThanOrEqual(1);
            for (const dep of dependents(claims, pick.claimId)) {
              const d = claims.find((c) => c.id === dep)!;
              expect(RANK[d.label], `${dep} is ${d.label}`).toBeLessThanOrEqual(RANK[claim!.label]!);
            }
          });
        }

        it('leaves the shared recording and the shared dataset as they were', async () => {
          const before = snapshot(id);
          const clean = await replayRun(id, { drop: [] });
          expect(clean.diverged).toBeNull();
          expect(clean.final).toEqual(r.final);
          expect(snapshot(id)).toBe(before);
        });
      });
    }
  });
}

describeDrop('one cited log, row, document, deploy or config id dropped (list_sources shows the changed counts, the divergence is where the id was used)', pickDownGrade, true);
describeDrop('one cited metric point dropped (only the calls that read that point change)', pickMetric, false);

describe('the step a drop is noticed at depends on what the drop changes', () => {
  it('a dropped metric point is noticed later than step 0 in at least one recording, so seq is not always 0', async () => {
    const seqs: number[] = [];
    for (const id of ids) {
      const out = await replayRun(id, { drop: [pickMetric(rec(id)).evidenceId] });
      seqs.push(out.diverged?.seq ?? -1);
    }
    expect(seqs.every((q) => q >= 0)).toBe(true);
    expect(seqs.some((q) => q > 0)).toBe(true);
  }, 60_000);

  it('a dropped log id changes list_sources (its counts) at step 0, but the reported divergence is the first other call that changes', async () => {
    const r = rec('R1');
    const first = r.steps.find((s) => s.step.toolCalls.some((c) => c.name === 'list_sources'));
    expect(first?.seq).toBe(0);
    const out = await replayRun('R1', { drop: [pickDownGrade(r).evidenceId] });
    expect(out.diverged).not.toBeNull();
    expect(out.diverged!.tool).not.toBe('list_sources');
    expect(out.diverged!.seq).toBeGreaterThan(0);
    expect(out.trace[0]!.calls.find((c) => c.name === 'list_sources')?.diverged).toBe(true);
    expect(out.trace[0]!.afterDivergence ?? false).toBe(false);
  });
});

describe('all the ids of one claim dropped: the claim is removed and what depends on it is capped', () => {
  for (const id of ids) {
    it(`${id}`, async () => {
      const r = rec(id);
      const pick = pickRemoval(r);
      const out = await replayRun(id, { drop: pick.evidenceIds });
      expect(out.diverged).not.toBeNull();
      expect(out.state).toBe('completed');

      const claims = out.final?.claims ?? [];
      const gone = claims.find((c) => c.id === pick.claimId);
      expect(gone?.label).toBe('removed');
      expect(gone?.status).toBe('removed');
      expect(gone?.history.at(-1)).toMatchObject({ actor: 'checker', to: 'removed', rule: 'no_valid_citation' });
      expect(gone?.citations.every((c) => c.status === 'unknown_id')).toBe(true);
      expect(out.check?.counts.removed).toBeGreaterThanOrEqual(1);
      expect(out.check?.rules.no_valid_citation ?? 0).toBeGreaterThanOrEqual(1);

      const deps = dependents(claims, pick.claimId);
      for (const dep of deps) {
        const d = claims.find((c) => c.id === dep)!;
        expect(['unverified', 'removed'], `${dep} depends on a removed claim`).toContain(d.label);
      }
      // A primary cause that depends on the removed claim cannot stay: the outcome flips.
      const primaryAffected = claims.some((c) => c.role === 'primary_cause' && (c.id === pick.claimId || deps.has(c.id))) || r.final?.claims.some((c) => c.role === 'primary_cause' && (c.id === pick.claimId || dependents(r.final?.claims ?? [], pick.claimId).has(c.id)));
      if (primaryAffected && r.final?.outcome === 'root_cause_found') {
        expect(out.final?.outcome).toBe('insufficient_evidence');
        expect(out.final?.outcome_flip?.from).toBe('root_cause_found');
        expect(out.check?.outcome_flip).toMatchObject({ from: 'root_cause_found', to: 'insufficient_evidence' });
      }
    }, 60_000);
  }

  it('R1: removing C2 caps the primary cause C1 and flips the outcome to insufficient_evidence', async () => {
    const r = rec('R1');
    const c2 = r.final?.claims.find((c) => c.id === 'C2');
    expect(c2).toBeDefined();
    const out = await replayRun('R1', { drop: c2!.citations.map((c) => c.evidence_id) });
    expect(out.final?.claims.find((c) => c.id === 'C2')?.label).toBe('removed');
    const c1 = out.final?.claims.find((c) => c.id === 'C1');
    expect(c1?.label).toBe('unverified');
    expect(c1?.role).toBe('hypothesis');
    expect(out.final?.outcome).toBe('insufficient_evidence');
  }, 60_000);
});

describe('a replay that cannot follow the recording is diverged_unrecoverable', () => {
  for (const id of ids) {
    it(`${id}: a role mismatch at the first step ends the run with that state and no review`, async () => {
      const r = structuredClone(rec(id));
      const first = r.steps[0]!;
      first.role = first.role === 'orchestrator' ? 'reviewer' : 'orchestrator';
      const out = await replayRunWith(depsFor({ [id]: r }), id);
      expect(out.state).toBe('diverged_unrecoverable');
      expect(out.abort?.reason).toMatch(/^diverged_unrecoverable: replay: step 0 was recorded for /);
      expect(out.review).toBeNull();
      expect(out.revised).toBeNull();
      // An investigation has no draft yet when its first step fails. A fixture run still checks the fixture draft it was given.
      if (r.meta.mode === 'investigation') {
        expect(out.draft).toBeNull();
        expect(out.final).toBeNull();
      } else {
        expect(out.draft).toEqual(r.fixture_draft);
      }
    });

    it(`${id}: a recording with its last step removed ends the run with that state`, async () => {
      const r = structuredClone(rec(id));
      r.steps.pop();
      const out = await replayRunWith(depsFor({ [id]: r }), id);
      expect(out.state).toBe('diverged_unrecoverable');
      expect(out.abort?.reason).toMatch(/no recorded step at seq/);
    });
  }

  it('the unmodified recordings the checks above copy from are untouched', () => {
    for (const id of ids) expect(rec(id).state).toBe('completed');
  });
});
