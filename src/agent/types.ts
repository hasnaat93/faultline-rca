import type { CheckedRca, CheckReport, ObjectionStatus, Rca, Review } from '../rca/model';
import type { Role } from '../contract/types';
import type { ToolSpecForModel } from '../contract/registry';

export type { Role };
/** Orchestrator phases: investigate (first draft), revise (after the review). The reviewer has one phase. */
export type Phase = 'investigate' | 'review' | 'revise';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

/** One model decision. `note` is a public one-sentence decision summary (at most 200 characters), not reasoning. */
export interface Step {
  note: string;
  toolCalls: ToolCall[];
  text?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  costUsd?: number;
  durationMs?: number;
  /** Size of the rendered prompt, for the cost-growth measurement. */
  promptChars?: number;
}

export interface ToolResultMessage {
  callId: string;
  name: string;
  /** JSON text of the tool body (or the denial or validation error). */
  content: string;
  isError: boolean;
}

export type TranscriptMessage =
  | { kind: 'user'; text: string }
  /** `providerBlocks` carries thinking blocks etc. exactly as the API returned them (anthropic driver). */
  | { kind: 'assistant'; step: Step; providerBlocks?: unknown[] }
  /** All results of one step's parallel calls, in call order. Rendered as ONE user message. */
  | { kind: 'tool_results'; results: ToolResultMessage[] };

export type ToolSpecForDriver = ToolSpecForModel;

export interface StepRequest {
  role: Role;
  phase: Phase;
  /** Global sequence number across roles and phases, 0-based. The replay driver is keyed by it. */
  seq: number;
  system: string;
  transcript: TranscriptMessage[];
  tools: ToolSpecForDriver[];
}

export interface StepResponse {
  step: Step;
  usage: Usage;
  providerBlocks?: unknown[];
}

export type DriverName = 'replay' | 'anthropic' | 'claude-code';

/** What a driver may fail with. None of these ever executes a tool. */
export type DriverErrorKind =
  | 'refusal'
  | 'max_tokens'
  | 'schema_enforcement_failed'
  | 'transport'
  | 'rate_limited'
  | 'malformed'
  | 'budget'
  | 'diverged_unrecoverable';

export class DriverError extends Error {
  constructor(
    readonly kind: DriverErrorKind,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'DriverError';
  }
}

export interface ToolResultRecord {
  callId: string;
  name: string;
  /** SHA-256 of the result text. */
  hash: string;
  chars: number;
  isError: boolean;
}

/** The loop asks a driver for the next step. The repo owns the loop; drivers only decide. */
export interface Driver {
  readonly name: DriverName;
  nextStep(req: StepRequest, signal?: AbortSignal): Promise<StepResponse>;
  /** Called by the loop after the tools of step `seq` ran, so the replay driver can compare hashes. */
  onToolResults?(seq: number, role: Role, results: ToolResultRecord[]): void;
}

export type Decision = 'allowed' | 'denied' | 'invalid';

export interface TraceCall {
  id: string;
  name: string;
  input: unknown;
  decision: Decision;
  isError: boolean;
  resultChars: number;
  resultHash: string;
  /** Set in replay when this call's result hash differs from the recording. */
  diverged?: boolean;
}

export interface TraceStep {
  seq: number;
  role: Role;
  phase: Phase;
  note: string;
  text?: string;
  calls: TraceCall[];
  usage: Usage;
  /** True for every step at or after the first divergence. */
  afterDivergence?: boolean;
}

export interface Divergence {
  seq: number;
  role: Role;
  tool: string;
  expectedHash: string;
  actualHash: string;
}

export type RunState =
  | 'completed'
  | 'aborted_no_submission'
  | 'aborted_step_limit'
  | 'aborted_tool_limit'
  | 'aborted_token_limit'
  | 'aborted_time_limit'
  | 'aborted_invalid_input'
  | 'aborted_driver_error'
  | 'diverged_unrecoverable';

export type PipelineMode = 'investigation' | 'review-fixture';

/** Everything the UI and the replay API need about one run. JSON-serialisable. */
export interface PipelineResult {
  runId: string;
  mode: PipelineMode;
  incidentId: string;
  state: RunState;
  /** Which role and limit ended an aborted run. */
  abort?: { role: Role; reason: string };
  /**
   * The orchestrator's first submit_rca. In review-fixture mode no orchestrator ran: `draft` is the
   * hand-written fixture draft the reviewer was given (and the checker checked), and
   * `ledgers.orchestrator` is the fixture ledger (ids the reviewer saw plus ids the fixture cites).
   * Null only when an aborted orchestrator never submitted.
   */
  draft: Rca | null;
  review: Review | null;
  /** The orchestrator's revision after the review (null if none or if the review approved). */
  revised: Rca | null;
  /** The checker's output on the revised RCA (or the draft when there was no revision). */
  final: CheckedRca | null;
  check: CheckReport | null;
  objections: ObjectionStatus[];
  ledgers: { orchestrator: string[]; reviewer: string[] };
  trace: TraceStep[];
  diverged: Divergence | null;
  totals: { steps: number; toolCalls: number; inputTokens: number; outputTokens: number; costUsd: number; wallMs: number };
}
