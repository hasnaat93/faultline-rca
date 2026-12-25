/**
 * The budget of a LIVE recording run (scripts/lib/live-run.ts passes these numbers to the loop as
 * its limits, and the role prompts state the same numbers to the model). It is smaller than the
 * replay limits in `limits.ts` because the claude-code driver re-sends the whole transcript at
 * every step and bills it again, so cost grows with transcript length (docs/plan.md 4, measured on
 * R3). A replay never hits these numbers: the replay limits are larger than the live ones.
 */
export const LIVE_BUDGET = {
  /** Model steps of the investigation phase, including the step that calls submit_rca. */
  orchestratorSteps: 7,
  /** Tool calls of the investigation phase. Every call of a step counts, terminal calls do not. */
  orchestratorToolCalls: 14,
  /** Model steps of the reviewer, including the step that calls submit_review. */
  reviewerSteps: 4,
  /** Model steps of the revision, including the step that calls submit_rca. */
  revisionSteps: 2,
} as const;
