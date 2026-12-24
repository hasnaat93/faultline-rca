import { notImplemented } from '../../src/util/stable';
import type { EvalRunId, Recording, RunId } from '../../src/agent/recording';
import type { PipelineResult } from '../../src/agent/types';

/**
 * One real model run with the `claude-code` driver: builds the store and an in-process MCP
 * client, runs the pipeline, spends through the ledger (refusing past the hard stop), scrubs,
 * and returns the recording. `scripts/record.ts` (R1 to R5) and `evals/run-model.ts` (Part A,
 * F2 to F7) both call it. It does not write files itself: callers decide where the result goes.
 */
export interface LiveRunSpec {
  runId: RunId | EvalRunId;
  mode: 'investigation' | 'review-fixture';
  /** `INC-1042`, `INC-1049`, `INC-1057` or `INC-1042-P` (see `data/incidents.json`). */
  incidentId: string;
  /** Fixture id (`F1` to `F7`) for review-fixture mode; the draft comes from `evals/drafts/`. */
  fixtureId?: string;
  label: string;
  model?: string;
  effort?: { orchestrator?: 'low' | 'medium' | 'high'; reviewer?: 'low' | 'medium' | 'high' };
  /** Attempt number for this case (kept and discarded runs are counted in `meta.attempts`). */
  attempt: number;
  /** Use the fake claude executable from tests; no spend. */
  dryRun?: boolean;
}

export interface LiveRunResult {
  result: PipelineResult;
  recording: Recording;
  costUsd: number;
}

export function liveRun(_spec: LiveRunSpec): Promise<LiveRunResult> {
  return notImplemented('liveRun');
}
