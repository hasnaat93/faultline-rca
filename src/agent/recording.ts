import { z } from 'zod';
import { CheckedRca, CheckReport, ObjectionStatus, Rca, RcaSchema, Review } from '../rca/model';
import type { PipelineMode, RunState, Step, Usage } from './types';

/**
 * A recording is only valid if this repo's own loop, prompts and tools produced it. NEVER
 * hand-write or edit a trace's model text. It stores the model's decisions, plus the hashes of the
 * tool results they met, so replay can run the real tools and say "diverged" when a result differs.
 */
export const RUN_IDS = ['R1', 'R2', 'R3', 'R4', 'R5'] as const;
export type RunId = (typeof RUN_IDS)[number];
/** Part A reviewer runs on fixture drafts F2 to F7 (F1 is R5). Stored under `evals/results/`, not `recordings/`, and never replayed by the hosted site. */
export const EVAL_RUN_IDS = ['F2', 'F3', 'F4', 'F5', 'F6', 'F7'] as const;
export type EvalRunId = (typeof EVAL_RUN_IDS)[number];

export interface RecordingMeta {
  run_id: RunId | EvalRunId;
  incident_id: string;
  mode: PipelineMode;
  /** Set in review-fixture mode (F1 ...). */
  fixture_id?: string;
  /** Shown above every run. R5: "Reviewer run on a fixture draft, not an investigation". */
  label: string;
  /** ISO date of the recording. */
  recorded_at: string;
  model: string;
  driver: 'claude-code' | 'anthropic';
  effort: { orchestrator?: string; reviewer?: string };
  /** Generation number from recordings/LOG.md (see docs/plan.md 3.2, freeze point). */
  generation: number;
  prompt_hash: string;
  tool_spec_hash: string;
  dataset_hash: string;
  /** Repo commit the run was made at, if known. */
  commit?: string;
  steps: number;
  tokens: { input: number; output: number };
  cost_usd: number;
  /** How many live runs were made for this case (kept and discarded). */
  attempts: number;
}

export interface RecordedToolResult {
  call_id: string;
  name: string;
  hash: string;
  chars: number;
  is_error: boolean;
}

export interface RecordedStep {
  seq: number;
  role: 'orchestrator' | 'reviewer';
  phase: 'investigate' | 'review' | 'revise';
  step: Step;
  usage: Usage;
  tool_results: RecordedToolResult[];
}

export interface Recording {
  meta: RecordingMeta;
  incident: { id: string; title: string; reporter_message: string };
  /** Review-fixture mode: the hand-written draft the reviewer was given. */
  fixture_draft?: Rca;
  steps: RecordedStep[];
  /** Facts as recorded, so tests can state outcomes without a replay. */
  draft: Rca | null;
  review: Review | null;
  revised: Rca | null;
  final: CheckedRca | null;
  check_report: CheckReport | null;
  objections: ObjectionStatus[];
  ledgers: { orchestrator: string[]; reviewer: string[] };
  state: RunState;
}

const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/** Light structural check used by `recordings.meta.test.ts` and the recorder before writing. */
export const RecordingMetaSchema = z.object({
  run_id: z.enum([...RUN_IDS, ...EVAL_RUN_IDS]),
  incident_id: z.string().min(1),
  mode: z.enum(['investigation', 'review-fixture']),
  fixture_id: z.string().optional(),
  label: z.string().min(1),
  recorded_at: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  model: z.string().min(1),
  driver: z.enum(['claude-code', 'anthropic']),
  effort: z.object({ orchestrator: z.string().optional(), reviewer: z.string().optional() }),
  generation: z.number().int().min(1),
  prompt_hash: Hex64,
  tool_spec_hash: Hex64,
  dataset_hash: Hex64,
  commit: z.string().optional(),
  steps: z.number().int().min(1),
  tokens: z.object({ input: z.number().int().min(0), output: z.number().int().min(0) }),
  cost_usd: z.number().min(0),
  attempts: z.number().int().min(1),
});

/** For the fixture drafts under `evals/drafts/` and `Recording.fixture_draft`. */
export const FixtureDraftSchema = RcaSchema;
