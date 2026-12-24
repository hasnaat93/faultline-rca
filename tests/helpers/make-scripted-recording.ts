import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { specsForRole } from '@/contract/registry';
import type { Role } from '@/contract/types';
import type { IncidentReport } from '@/data/schema';
import { datasetHash } from '@/data/serialize';
import { createStore, type Store } from '@/data/store';
import type { EvidenceCallOutcome, EvidenceClient } from '@/mcp/client';
import { runPipeline, type PipelineOptions } from '@/agent/pipeline';
import type { Recording, RecordedStep } from '@/agent/recording';
import type { Rca } from '@/rca/model';
import type { ReplayDeps } from '@/agent/replay-service';
import type { PipelineResult } from '@/agent/types';
import { sha256Hex } from '@/util/stable';
import { executeTool, makeToolContext } from '@/tools/registry';
import { getTaint } from '@/tools/injection-scan';
import { makeMiniDataset } from './mini-dataset';
import { call, createScriptedDriver, step, type ScriptedDriver, type ScriptedEntry } from './scripted-driver';

/**
 * Test doubles for the pipeline and replay tests, and the builder of the one committed
 * test-only recording (`tests/fixtures/scripted-recording.json`).
 *
 * That recording comes from running the real pipeline, loop, tools and checker against the small
 * hand-built dataset in `mini-dataset.ts` with a SCRIPTED driver, so its model text was written by
 * a person for a test. It is labelled "test fixture, not a model run", is never shown in the app
 * and is never put in `RECORDINGS`. It replays with zero divergence only against `makeMiniDataset()`.
 */
export const FIXTURE_LABEL_TEXT = 'test fixture, not a model run';
export const SCRIPTED_RECORDING_PATH = fileURLToPath(new URL('../fixtures/scripted-recording.json', import.meta.url));

export const MINI_INCIDENT: IncidentReport = {
  id: 'INC-9001',
  title: 'Test incident: one zone offers no slots',
  reported_at: '2026-03-14T08:20:00Z',
  reporter: 'Test reporter',
  message: 'Customers in one zone see no delivery slots. The inventory feed was also slow. Please find out why.',
};

export function makeMiniStore(dropIds: ReadonlySet<string> = new Set()): Store {
  return createStore(makeMiniDataset(), { dropIds });
}

/** An EvidenceClient that runs the real tool executor over a store. Counts calls and keeps a log. */
export interface ToolClient extends EvidenceClient {
  readonly log: ReadonlyArray<{ name: string; args: unknown }>;
  readonly closed: boolean;
}

export function makeToolClient(store: Store, role: Role = 'orchestrator'): ToolClient {
  const ctx = makeToolContext(store, role);
  const log: Array<{ name: string; args: unknown }> = [];
  let count = 0;
  let closed = false;
  return {
    get log() {
      return log;
    },
    get closed() {
      return closed;
    },
    get callCount() {
      return count;
    },
    async listTools() {
      return specsForRole(role);
    },
    async callTool(name: string, args: unknown): Promise<EvidenceCallOutcome> {
      count += 1;
      log.push({ name, args: structuredClone(args) });
      const r = executeTool(name, args, ctx);
      return { isError: r.isError, text: r.text };
    },
    async close() {
      closed = true;
    },
  };
}

const T0 = '2026-03-14T05:00:00Z';
const T1 = '2026-03-14T08:00:00Z';
const L0 = '2026-03-14T06:00:00Z';
const L1 = '2026-03-14T07:00:00Z';

export const IDS = {
  log: 'LOG-000003',
  zoneRow: 'ROW-zones-Z3',
  auditRow: 'ROW-zone_audit-A1',
  deployScheduler: 'DEP-0232',
  deployInventory: 'DEP-0231',
  metric: 'MET-slots_offered_z3-20260314T0610',
  doc: 'DOC-rb-slots-1',
} as const;

/** The scripted draft: C2 is confirmed on one citation (the checker downgrades it), C3 will draw an unanswered objection. */
export function scriptedDraft(): Rca {
  return {
    outcome: 'root_cause_found',
    summary: 'Zone Z3 has no capacity profile and the slot-scheduler deploy treats that as zero capacity.',
    claims: [
      {
        id: 'C1',
        text: 'Zone Z3 has no capacity profile, so it offers no slots.',
        role: 'primary_cause',
        label: 'confirmed',
        citations: [
          { evidence_id: IDS.log, quote: 'zone=Z3 capacity_profile=null capacity=0' },
          { evidence_id: IDS.zoneRow, quote: 'capacity_profile_id=null' },
        ],
      },
      {
        id: 'C2',
        text: 'The slot-scheduler deploy reads capacity profiles from the zones table, so a missing profile means no slots.',
        role: 'mechanism',
        label: 'confirmed',
        citations: [{ evidence_id: IDS.deployScheduler, quote: 'read capacity profiles from the zones table' }],
        depends_on: ['C1'],
      },
      {
        id: 'C3',
        text: 'The inventory-sync deploy is not the cause of the missing slots.',
        role: 'ruled_out',
        label: 'likely',
        citations: [{ evidence_id: IDS.deployInventory, quote: 'deploy inventory-sync v4.2.1: fix retry loop' }],
      },
      {
        id: 'C4',
        text: 'The Z3 slot count was zero from 06:10.',
        role: 'impact',
        label: 'likely',
        citations: [{ evidence_id: IDS.metric, quote: 'slots_offered_z3 2026-03-14T06:10Z = 0' }],
      },
    ],
    next_steps: [{ text: 'Ask the zone owner to assign a capacity profile to Z3.', needs_human_approval: true }],
    open_questions: [],
    flags: [],
  };
}

export function scriptedReview() {
  return {
    verdict: 'revise',
    objections: [
      { id: 'O1', claim_id: 'C2', type: 'overstated_label', text: 'Confirmed rests on one deploy note.', evidence_ids: [IDS.deployScheduler] },
      { id: 'O2', claim_id: 'C3', type: 'alternative_not_excluded', text: 'The inventory-sync change is only said to be unrelated, not shown.', evidence_ids: [] },
    ],
    checked: ['C1', 'C2', 'C3', 'C4'],
  };
}

/**
 * The revision: C2's text changes but it stays `confirmed` on one citation (the checker will
 * downgrade it), C3 is left alone (objection unaddressed), and C5 cites an item seen only
 * during the revision (it counts only because the revision's ledger joins the orchestrator's).
 */
export function scriptedRevised(): Rca {
  const d = scriptedDraft();
  d.claims[1] = {
    ...d.claims[1]!,
    text: 'The slot-scheduler deploy reads capacity profiles from the zones table, which the zone lacked.',
  };
  d.claims.push({
    id: 'C5',
    text: 'A migration set the capacity profile of Z3 to empty.',
    role: 'fact',
    label: 'likely',
    citations: [{ evidence_id: IDS.auditRow, quote: 'actor=migration:m_0147' }],
  });
  return d;
}

/** One driver serves orchestrator (seq 0-3), reviewer (seq 4-5) and revision (seq 6-7). */
export function scriptedEntries(opts: { review?: unknown; revised?: unknown; draft?: unknown } = {}): ScriptedEntry[] {
  return [
    step('List sources and changes.', [call('a1', 'list_sources', {}), call('a2', 'list_changes', { from: T0, to: T1 })]),
    step('Read the log, the zone row and the metric.', [
      call('b1', 'search_logs', { from: L0, to: L1, contains: 'capacity_profile=null' }),
      call('b2', 'query_rows', { table: 'zones', columns: ['zone_id', 'name', 'capacity_profile_id'], where: [{ column: 'zone_id', op: '=', value: 'Z3' }] }),
      call('b3', 'get_metric', { series: 'slots_offered_z3', from: L0, to: '2026-03-14T08:00:00Z', step: '15m' }),
    ]),
    step('Dry-run the main claim.', [
      call('c1', 'check_claim', {
        label: 'confirmed',
        citations: [
          { evidence_id: IDS.log, quote: 'zone=Z3 capacity_profile=null capacity=0' },
          { evidence_id: IDS.zoneRow, quote: 'capacity_profile_id=null' },
        ],
      }),
    ]),
    step('Submit the draft.', [call('d1', 'submit_rca', opts.draft ?? scriptedDraft())]),
    step('Look for other sources of truth.', [
      call('e1', 'search_docs', { query: 'capacity profile slots' }),
      call('e2', 'query_rows', { table: 'zone_audit', columns: ['audit_id', 'zone_id'], where: [{ column: 'zone_id', op: '=', value: 'Z3' }] }),
    ]),
    step('Submit the review.', [call('f1', 'submit_review', opts.review ?? scriptedReview())]),
    step('Check the audit history.', [call('g1', 'query_rows', { table: 'zone_audit', columns: ['audit_id', 'zone_id'], where: [{ column: 'zone_id', op: '=', value: 'Z3' }] })]),
    step('Submit the revision.', [call('h1', 'submit_rca', opts.revised ?? scriptedRevised())]),
  ];
}

export interface ScriptedRun {
  result: PipelineResult;
  driver: ScriptedDriver;
  client: ToolClient;
  store: Store;
}

/** Runs the real pipeline over the mini store with the scripted driver (or the entries given). */
export async function runScriptedPipeline(over: Partial<PipelineOptions> & { entries?: ScriptedEntry[] } = {}): Promise<ScriptedRun> {
  const store = makeMiniStore();
  const client = makeToolClient(store);
  const driver = createScriptedDriver(over.entries ?? scriptedEntries(), { name: 'replay' });
  const { entries: _entries, ...rest } = over;
  const result = await runPipeline({
    runId: 'scripted',
    mode: 'investigation',
    incident: MINI_INCIDENT,
    driver,
    client,
    store,
    taint: getTaint(store),
    ...rest,
  });
  return { result, driver, client, store };
}

const HEX = (s: string): string => sha256Hex(s);

/**
 * Builds a Recording from a pipeline result. Every step comes from `result.trace`, which the
 * loop wrote: ids, inputs, notes, usage and the hash of every tool result, terminal calls included.
 */
export function recordingFromResult(result: PipelineResult, incident: IncidentReport, fixtureDraft?: PipelineResult['draft']): Recording {
  const steps: RecordedStep[] = result.trace.map((t) => ({
    seq: t.seq,
    role: t.role,
    phase: t.phase,
    step: { note: t.note, toolCalls: t.calls.map((c) => ({ id: c.id, name: c.name, input: c.input })), ...(t.text !== undefined ? { text: t.text } : {}) },
    usage: t.usage,
    tool_results: t.calls.map((c) => ({ call_id: c.id, name: c.name, hash: c.resultHash, chars: c.resultChars, is_error: c.isError })),
  }));
  return {
    meta: {
      // The schema has no value for "scripted test double"; these are placeholders that no real run uses.
      run_id: 'R1',
      incident_id: incident.id,
      mode: result.mode,
      label: FIXTURE_LABEL_TEXT,
      recorded_at: '2026-01-01',
      model: 'scripted-test-double',
      driver: 'claude-code',
      effort: {},
      generation: 1,
      prompt_hash: HEX(FIXTURE_LABEL_TEXT + ' prompts'),
      tool_spec_hash: HEX(FIXTURE_LABEL_TEXT + ' tools'),
      dataset_hash: datasetHash(makeMiniDataset()),
      steps: steps.length,
      tokens: { input: result.totals.inputTokens, output: result.totals.outputTokens },
      cost_usd: result.totals.costUsd,
      attempts: 1,
    },
    incident: { id: incident.id, title: incident.title, reporter_message: incident.message },
    ...(fixtureDraft ? { fixture_draft: fixtureDraft } : {}),
    steps,
    draft: result.mode === 'review-fixture' ? null : result.draft,
    review: result.review,
    revised: result.revised,
    final: result.final,
    check_report: result.check,
    objections: result.objections,
    ledgers: result.ledgers,
    state: result.state,
  };
}

/** The test-only recording: the scripted investigation with a revision, over the mini dataset. */
export async function buildScriptedRecording(): Promise<Recording> {
  const { result } = await runScriptedPipeline();
  if (result.state !== 'completed') throw new Error(`scripted run did not complete: ${result.state}`);
  return recordingFromResult(result, MINI_INCIDENT);
}

export function scriptedRecordingJson(rec: Recording): string {
  return `${JSON.stringify(rec, null, 2)}\n`;
}

export function readScriptedRecording(): Recording {
  return JSON.parse(readFileSync(SCRIPTED_RECORDING_PATH, 'utf8')) as Recording;
}

/** ReplayDeps over the mini dataset, for tests of the replay service and of the API wiring. */
export function miniReplayDeps(recordings: Record<string, Recording | undefined>, over: Partial<ReplayDeps> = {}): ReplayDeps & { clients: ToolClient[] } {
  const clients: ToolClient[] = [];
  return {
    recordings,
    incidents: [MINI_INCIDENT],
    createStore: (dropIds) => makeMiniStore(dropIds),
    connect: async (store) => {
      const c = makeToolClient(store);
      clients.push(c);
      return c;
    },
    taint: (store) => getTaint(store),
    clients,
    ...over,
  };
}
