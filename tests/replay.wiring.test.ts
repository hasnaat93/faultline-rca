import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getDataset, getStore } from '@/data/load';
import { datasetHash } from '@/data/serialize';
import { connectInProcess } from '@/mcp/client';
import { runPipeline } from '@/agent/pipeline';
import type { Recording } from '@/agent/recording';
import type { IncidentReport } from '@/data/schema';
import { getTaint } from '@/tools/injection-scan';
import incidents from '../data/incidents.json';
import { call, createScriptedDriver, step } from './helpers/scripted-driver';
import { recordingFromResult } from './helpers/make-scripted-recording';

/**
 * The hosted replay wiring (`src/app/api/_lib/replay-wiring.ts`) against the REAL generated
 * dataset. A scripted driver (test double, its text written for this test) makes a run through the
 * real loop, the in-process MCP client as the `orchestrator` role and the real tools; that run is
 * turned into a recording and replayed through the wiring, which uses the shared store and the
 * `public` role. An unmodified replay must not diverge, and dropping a cited id must.
 */
const held = vi.hoisted(() => ({ recordings: {} as Record<string, unknown> }));
vi.mock('@rec', () => ({ RECORDINGS: held.recordings }));

const INCIDENT = incidents.find((i) => i.id === 'INC-1042') as IncidentReport;
const LOG_ID = 'LOG-006067';
const DEPLOY_ID = 'DEP-0232';

function rca() {
  return {
    outcome: 'root_cause_found',
    summary: 'Test script: a deploy made a missing capacity profile mean zero capacity.',
    claims: [
      {
        id: 'C1',
        text: 'Zone Z3 had no capacity profile and offered zero slots from 06:12.',
        role: 'primary_cause',
        label: 'likely',
        citations: [{ evidence_id: LOG_ID, quote: 'capacity_profile=null capacity=0 slots_offered=0' }],
      },
      {
        id: 'C2',
        text: 'The scheduler deploy at 06:10 made a missing profile mean capacity 0.',
        role: 'mechanism',
        label: 'likely',
        citations: [{ evidence_id: DEPLOY_ID, quote: 'a zone with a missing capacity profile now gets capacity 0' }],
        depends_on: ['C1'],
      },
      {
        id: 'C3',
        text: 'The inventory-sync deploy at 06:01 changed the supplier feed client, not slot capacity.',
        role: 'ruled_out',
        label: 'likely',
        citations: [{ evidence_id: 'DEP-0231', quote: 'Batched supplier feed client' }],
      },
    ],
    next_steps: [{ text: 'Ask the zone owner to assign a profile to Z3.', needs_human_approval: true }],
    open_questions: [],
    flags: [],
  };
}

const review = {
  verdict: 'revise',
  objections: [{ id: 'O1', claim_id: 'C2', type: 'overstated_label', text: 'One deploy note only.', evidence_ids: [DEPLOY_ID] }],
  checked: ['C1', 'C2', 'C3'],
};

let recording: Recording;
let original: Awaited<ReturnType<typeof runPipeline>>;

beforeAll(async () => {
  const store = getStore();
  const client = await connectInProcess(store, { caller: 'orchestrator' });
  const driver = createScriptedDriver(
    [
      step('Read the logs and changes for Z3.', [
        call('a1', 'search_logs', { from: '2026-03-14T05:00:00Z', to: '2026-03-14T09:00:00Z', contains: 'Z3' }),
        call('a2', 'list_changes', { from: '2026-03-14T05:00:00Z', to: '2026-03-14T09:00:00Z' }),
      ]),
      step('Submit the draft.', [call('b1', 'submit_rca', rca())]),
      step('Look at the deploy again.', [call('c1', 'get_evidence', { id: DEPLOY_ID })]),
      step('Submit the review.', [call('d1', 'submit_review', review)]),
      step('Submit the revision.', [call('e1', 'submit_rca', rca())]),
    ],
    { name: 'replay' },
  );
  try {
    original = await runPipeline({ runId: 'R1', mode: 'investigation', incident: INCIDENT, driver, client, store, taint: getTaint(store) });
  } finally {
    await client.close();
  }
  recording = recordingFromResult(original, INCIDENT);
  recording.meta.dataset_hash = datasetHash(getDataset());
  held.recordings.R1 = recording;
});

describe('replay wiring over the real dataset', () => {
  it('the scripted run completed through real tools', () => {
    expect(original.abort).toBeUndefined();
    expect(original.state).toBe('completed');
    expect(original.totals.toolCalls).toBe(3);
    expect(original.final?.claims.map((c) => c.id)).toEqual(['C1', 'C2', 'C3']);
  });

  it('an unmodified replay does not diverge and reproduces the recorded outcome', async () => {
    const { replayRun } = await import('@/app/api/_lib/replay-wiring');
    const out = await replayRun('R1', { drop: [] });
    expect(out.diverged).toBeNull();
    expect(out.state).toBe('completed');
    expect(out.final).toEqual(original.final);
    expect(out.check).toEqual(original.check);
    expect(out.objections).toEqual(original.objections);
    expect(out.ledgers).toEqual(original.ledgers);
  });

  it('dropping a cited id diverges at the first step that met it, continues, and the checker reacts', async () => {
    const { replayRun } = await import('@/app/api/_lib/replay-wiring');
    const out = await replayRun('R1', { drop: [DEPLOY_ID] });
    expect(out.diverged).not.toBeNull();
    expect(out.diverged?.seq).toBe(0);
    expect(out.diverged?.tool).toBe('list_changes');
    expect(out.state).toBe('completed');
    const c2 = out.final?.claims.find((c) => c.id === 'C2');
    expect(c2?.status).toBe('removed');
    expect(c2?.citations[0]?.status).toBe('unknown_id');
    expect(c2?.history.at(-1)).toMatchObject({ actor: 'checker', rule: 'no_valid_citation' });
    // The other claims keep their labels: the drop touched one id only.
    expect(out.final?.claims.find((c) => c.id === 'C1')?.label).toBe('likely');
  });
});
