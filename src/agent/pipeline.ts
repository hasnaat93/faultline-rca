import { notImplemented } from '../util/stable';
import type { EvidenceClient } from '../mcp/client';
import type { Store } from '../data/store';
import type { IncidentReport } from '../data/schema';
import type { Rca } from '../rca/model';
import type { Limits } from './limits';
import type { Driver, PipelineMode, PipelineResult } from './types';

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
  store: Store;
  limits?: Partial<Limits>;
  signal?: AbortSignal;
}

export function runPipeline(_opts: PipelineOptions): Promise<PipelineResult> {
  return notImplemented('runPipeline');
}
