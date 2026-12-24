/** Loop limits (docs/plan.md 3.6). One place; tests and the loop both import it. */
export interface Limits {
  /** Model steps per role phase. */
  orchestratorSteps: number;
  orchestratorToolCalls: number;
  reviewerSteps: number;
  revisionSteps: number;
  /** Wall time for the whole pipeline. */
  wallMs: number;
  /** Per-step transport retries. */
  stepRetries: number;
  /** Consecutive invalid tool inputs before the role is aborted. */
  maxConsecutiveInvalid: number;
  /** Cumulative input tokens per role run (input, cache read and cache creation), `anthropic` driver only. */
  maxInputTokens: number;
}

export const LIMITS_REPLAY: Limits = {
  orchestratorSteps: 14,
  orchestratorToolCalls: 28,
  reviewerSteps: 8,
  revisionSteps: 4,
  wallMs: 120_000,
  stepRetries: 2,
  maxConsecutiveInvalid: 3,
  maxInputTokens: 250_000,
};

export const LIMITS_LIVE: Limits = { ...LIMITS_REPLAY, wallMs: 600_000 };

/** Sent once when a role ends a turn without calling its terminal tool. */
export const NUDGE_TEXT = (terminalTool: string): string => `Finish by calling ${terminalTool}.`;
