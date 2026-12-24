import { notImplemented } from '../util/stable';
import type { EvidenceClient } from '../mcp/client';
import type { Store } from '../data/store';
import type { Limits } from './limits';
import type { Driver, Phase, Role, ToolCall, TraceStep, TranscriptMessage, Usage } from './types';

/**
 * One role's agent loop. The repo owns it: it asks the driver for the next step (tool calls or
 * final), validates each input against its schema, runs the tool through the policy check and
 * the MCP client, appends the result, and repeats within step, tool-call, time and retry limits.
 * Docs/plan.md 3.6 and 3.7 have the exact rules. No module under `src/agent/` imports `src/tools/`
 * except `registry.ts` for specs and `ledgerIds` (checked by `agent.mcp-only.test.ts`): evidence
 * is reached only through the `EvidenceClient`.
 */
export interface RoleRunInput {
  role: Role;
  phase: Phase;
  system: string;
  /** First user message for this role. */
  prompt: string;
  /** Continue an existing transcript (the orchestrator's revision). */
  transcript?: TranscriptMessage[];
  driver: Driver;
  client: EvidenceClient;
  limits: Limits;
  /** Global seq of the first step of this run. */
  startSeq: number;
  deadlineMs: number;
  signal?: AbortSignal;
}

export type RoleEnd =
  | { kind: 'submitted'; input: unknown }
  | { kind: 'aborted'; reason: 'no_submission' | 'step_limit' | 'tool_limit' | 'time_limit' | 'invalid_input' | 'driver_error' | 'diverged_unrecoverable'; detail: string };

export interface RoleRunOutput {
  end: RoleEnd;
  transcript: TranscriptMessage[];
  trace: TraceStep[];
  /** Ids this role saw (see `ledgerIds`), in first-seen order. */
  ledger: string[];
  nextSeq: number;
  usage: Usage;
  toolCalls: number;
}

export function runRole(_input: RoleRunInput): Promise<RoleRunOutput> {
  return notImplemented('runRole');
}

export type { ToolCall, Store };
