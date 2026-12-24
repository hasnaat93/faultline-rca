import type { EvidenceClient } from '../mcp/client';
import type { IncidentReport } from '../data/schema';
import { checkRca, objectionStatuses, type CheckContext } from '../rca/checker';
import { RcaSchema, ReviewSchema } from '../rca/model';
import type { CheckedRca, CheckReport, ObjectionStatus, Rca, Review } from '../rca/model';
import { LIMITS_REPLAY, type Limits } from './limits';
import { runRole, type RoleEnd, type RoleRunOutput } from './loop';
import { buildOrchestratorPrompt, buildRevisionPrompt } from './prompts/orchestrator';
import { buildReviewerPrompt } from './prompts/reviewer';
import { systemPromptFor } from './roles';
import type { Divergence, Driver, PipelineMode, PipelineResult, Role, RunState, TraceStep, TranscriptMessage, Usage } from './types';

/**
 * One investigation (docs/plan.md 3.1):
 *  1. orchestrator loop -> submit_rca (the draft)
 *  2. reviewer loop in a fresh context (incident report and draft only) -> submit_review
 *  3. orchestrator revises once -> submit_rca
 *  4. checker on the revised RCA with the orchestrator's ledger; outcome flip
 *  5. each objection marked addressed or unaddressed
 *  6. draft, revised and final kept side by side
 * Mode `review-fixture` skips 1 and 3, feeds `fixtureDraft` to the reviewer and checks the
 * unrevised draft with a `fixture` ledger.
 *
 * Rules this implementation applies (all covered by `tests/pipeline*.test.ts`):
 * - Sequence numbers are global and never reused: orchestrator steps, then reviewer steps, then
 *   the revision steps. The revision starts at the reviewer's next seq, not at the orchestrator's.
 * - The reviewer's first message is `buildReviewerPrompt(incident, draft)` and nothing else. Its
 *   ledger is its own. The checker gets the orchestrator's ledger (investigation plus revision
 *   runs) and the reviewer's ledger only as `reviewerSeen`, which is for display.
 * - A review that approves ends the pipeline: no revision, `revised` is null, `final` checks the draft.
 * - If a role is aborted after a draft exists, the draft is still checked: `final` and `check`
 *   describe the draft (never a revision that did not happen), every objection is unaddressed,
 *   and `state` and `abort` say which role ended and why. Before any draft, they are null.
 * - In review-fixture mode `draft` holds the fixture draft, `ledgers.orchestrator` holds the fixture
 *   ledger the checker used (every id the reviewer saw plus every id the fixture cites) and
 *   `check.ledger_kind` is `fixture`. No orchestrator ran.
 * - `totals.costUsd` sums the costs drivers reported. A driver that reports none adds 0.
 *   `totals.inputTokens` counts input, cache-read and cache-creation tokens.
 */
export interface PipelineOptions {
  runId: string;
  mode: PipelineMode;
  incident: IncidentReport;
  /** Required in review-fixture mode. */
  fixtureDraft?: Rca;
  /** One driver per role may be given; a single driver serves both when only `driver` is set. */
  driver: Driver;
  reviewerDriver?: Driver;
  client: EvidenceClient;
  /** Only evidence lookup by id is needed (a `Store` satisfies it). */
  store: CheckContext['store'];
  /** Ids flagged by the injection scan (`getTaint(store)`). Required: without it a tainted citation would count. */
  taint: ReadonlySet<string>;
  limits?: Partial<Limits>;
  signal?: AbortSignal;
}

const STATE_FOR_REASON: Record<Extract<RoleEnd, { kind: 'aborted' }>['reason'], RunState> = {
  no_submission: 'aborted_no_submission',
  step_limit: 'aborted_step_limit',
  tool_limit: 'aborted_tool_limit',
  token_limit: 'aborted_token_limit',
  time_limit: 'aborted_time_limit',
  invalid_input: 'aborted_invalid_input',
  driver_error: 'aborted_driver_error',
  diverged_unrecoverable: 'diverged_unrecoverable',
};

/** Distinct ids cited in claims, in order of first use. The fixture ledger adds these to what the reviewer saw. */
function citedIds(rca: Rca): string[] {
  const out: string[] = [];
  for (const c of rca.claims) for (const ct of c.citations) if (!out.includes(ct.evidence_id)) out.push(ct.evidence_id);
  return out;
}

function union(...lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const id of list) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

/** The replay driver's first divergence, if the driver reports one. */
function divergenceOf(d: Driver | undefined): Divergence | null {
  const v = (d as { divergence?: Divergence | null } | undefined)?.divergence;
  return v ?? null;
}

function earlier(a: Divergence | null, b: Divergence | null): Divergence | null {
  if (!a) return b;
  if (!b) return a;
  return b.seq < a.seq ? b : a;
}

export async function runPipeline(opts: PipelineOptions): Promise<PipelineResult> {
  const startedAt = Date.now();
  const limits: Limits = { ...LIMITS_REPLAY, ...opts.limits };
  const deadlineMs = startedAt + limits.wallMs;
  const reviewerDriver = opts.reviewerDriver ?? opts.driver;
  const fixtureMode = opts.mode === 'review-fixture';
  if (fixtureMode && !opts.fixtureDraft) throw new Error('review-fixture mode needs fixtureDraft');

  const trace: TraceStep[] = [];
  const usages: Usage[] = [];
  let toolCalls = 0;
  let seq = 0;
  let orchestratorLedger: string[] = [];
  let reviewerLedger: string[] = [];
  let draft: Rca | null = null;
  let review: Review | null = null;
  let revised: Rca | null = null;
  let state: RunState = 'completed';
  let abort: PipelineResult['abort'];

  const take = (out: RoleRunOutput): void => {
    trace.push(...out.trace);
    usages.push(out.usage);
    toolCalls += out.toolCalls;
    seq = out.nextSeq;
  };
  /** Records an aborted role and returns true when the run must stop. */
  const stopIfAborted = (role: Role, out: RoleRunOutput): boolean => {
    if (out.end.kind !== 'aborted') return false;
    state = STATE_FOR_REASON[out.end.reason];
    abort = { role, reason: out.end.detail ? `${out.end.reason}: ${out.end.detail}`.slice(0, 300) : out.end.reason };
    return true;
  };

  let orchestratorTranscript: TranscriptMessage[] = [];

  if (fixtureMode) {
    draft = structuredClone(opts.fixtureDraft as Rca);
  } else {
    const out = await runRole({
      role: 'orchestrator',
      phase: 'investigate',
      system: systemPromptFor('orchestrator'),
      prompt: buildOrchestratorPrompt(opts.incident),
      driver: opts.driver,
      client: opts.client,
      limits,
      startSeq: seq,
      deadlineMs,
      signal: opts.signal,
    });
    take(out);
    orchestratorLedger = out.ledger;
    orchestratorTranscript = out.transcript;
    if (!stopIfAborted('orchestrator', out) && out.end.kind === 'submitted') draft = RcaSchema.parse(out.end.input);
  }

  if (draft && state === 'completed') {
    // A fresh context: the incident report and the draft only. Nothing of the orchestrator's run goes in.
    const out = await runRole({
      role: 'reviewer',
      phase: 'review',
      system: systemPromptFor('reviewer'),
      prompt: buildReviewerPrompt(opts.incident, draft),
      driver: reviewerDriver,
      client: opts.client,
      limits,
      startSeq: seq,
      deadlineMs,
      signal: opts.signal,
    });
    take(out);
    reviewerLedger = out.ledger;
    if (!stopIfAborted('reviewer', out) && out.end.kind === 'submitted') review = ReviewSchema.parse(out.end.input);
  }

  if (draft && review && review.verdict === 'revise' && !fixtureMode && state === 'completed') {
    const out = await runRole({
      role: 'orchestrator',
      phase: 'revise',
      system: systemPromptFor('orchestrator'),
      prompt: buildRevisionPrompt(review),
      transcript: orchestratorTranscript,
      driver: opts.driver,
      client: opts.client,
      limits,
      startSeq: seq,
      deadlineMs,
      signal: opts.signal,
    });
    take(out);
    // The revision may have called tools: what it saw counts for its citations too.
    orchestratorLedger = union(orchestratorLedger, out.ledger);
    if (!stopIfAborted('orchestrator', out) && out.end.kind === 'submitted') revised = RcaSchema.parse(out.end.input);
  }

  let final: CheckedRca | null = null;
  let check: CheckReport | null = null;
  let objections: ObjectionStatus[] = [];
  let ledgerUsed = orchestratorLedger;
  if (draft) {
    if (fixtureMode) ledgerUsed = union(reviewerLedger, citedIds(draft));
    const checked = checkRca(
      revised ?? draft,
      {
        store: opts.store,
        ledger: new Set(ledgerUsed),
        ledgerKind: fixtureMode ? 'fixture' : 'orchestrator',
        taint: opts.taint,
        reviewerSeen: new Set(reviewerLedger),
      },
      { draft, review },
    );
    final = checked.rca;
    check = checked.report;
    objections = review ? objectionStatuses(review.objections, draft, final) : [];
  }

  const sum = (pick: (u: Usage) => number | undefined): number => usages.reduce((n, u) => n + (pick(u) ?? 0), 0);
  return {
    runId: opts.runId,
    mode: opts.mode,
    incidentId: opts.incident.id,
    state,
    ...(abort ? { abort } : {}),
    draft,
    review,
    revised,
    final,
    check,
    objections,
    ledgers: { orchestrator: ledgerUsed, reviewer: reviewerLedger },
    trace,
    diverged: earlier(divergenceOf(opts.driver), divergenceOf(reviewerDriver)),
    totals: {
      steps: trace.length,
      toolCalls,
      inputTokens: sum((u) => u.inputTokens) + sum((u) => u.cacheReadTokens) + sum((u) => u.cacheCreationTokens),
      outputTokens: sum((u) => u.outputTokens),
      costUsd: sum((u) => u.costUsd),
      wallMs: Date.now() - startedAt,
    },
  };
}
