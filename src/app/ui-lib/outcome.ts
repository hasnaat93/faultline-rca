import type { PipelineResult, RunState } from '@/agent/types';

export type OutcomeTone = 'found' | 'insufficient' | 'aborted' | 'fixture' | 'stopped';

export interface OutcomeModel {
  tone: OutcomeTone;
  /** One plain sentence. */
  sentence: string;
  detail?: string;
}

/** The limit that ended an aborted run, as a phrase that follows "the orchestrator" or "the reviewer". */
const ABORT_PHRASE: Partial<Record<RunState, string>> = {
  aborted_no_submission: 'ended its turn twice without submitting a result',
  aborted_step_limit: 'reached the step limit',
  aborted_tool_limit: 'reached the tool-call limit',
  aborted_token_limit: 'reached the token limit',
  aborted_time_limit: 'reached the time limit',
  aborted_invalid_input: 'sent three invalid inputs in a row',
  aborted_driver_error: 'could not get a usable answer from the model driver',
};

export function isAborted(state: RunState): boolean {
  return state.startsWith('aborted_');
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The plain-sentence outcome that sits under the heavy rule. Every branch is a fact about the run, never about the model's quality. */
export function outcomeModel(r: PipelineResult): OutcomeModel {
  if (r.state === 'diverged_unrecoverable') {
    return {
      tone: 'stopped',
      sentence: 'Replay stopped: a recorded step is missing or belongs to a different role than the run now needs.',
      detail: 'No conclusion is drawn from this replay. The Steps tab shows how far it got.',
    };
  }
  if (isAborted(r.state)) {
    const role = r.abort?.role ?? 'orchestrator';
    const phrase = ABORT_PHRASE[r.state] ?? 'stopped early';
    return {
      tone: 'aborted',
      sentence: `Run aborted: the ${role} ${phrase}. No root cause is concluded from this run.`,
      detail: r.final
        ? 'The sentences below are the draft the run had submitted. The checker ran on it, but the review did not finish.'
        : 'No draft was submitted. The Steps tab shows how far the run got.',
    };
  }
  if (r.mode === 'review-fixture') {
    const objections = r.review?.objections.length ?? 0;
    const verdict = r.review ? r.review.verdict : 'none';
    const counts = r.check?.counts;
    return {
      tone: 'fixture',
      sentence: `Hand-written fixture draft, not an investigation. Reviewer verdict: ${verdict}, ${plural(objections, 'objection', 'objections')}.`,
      detail: counts
        ? `The checker kept ${counts.kept}, downgraded ${counts.downgraded} and removed ${counts.removed} of the draft's sentences.`
        : undefined,
    };
  }
  const final = r.final;
  if (!final) {
    return { tone: 'stopped', sentence: 'No result was produced for this run.' };
  }
  if (final.outcome === 'insufficient_evidence') {
    return {
      tone: 'insufficient',
      sentence: 'No root cause established: evidence is insufficient.',
      detail: final.outcome_flip
        ? 'The draft claimed a root cause. The checker changed the outcome because the primary cause did not survive checking.'
        : 'Hypotheses are shown as unverified. The open questions say what would settle it.',
    };
  }
  const primary = final.claims.find((c) => c.role === 'primary_cause');
  const how = primary && primary.label !== 'removed' ? `the primary cause is ${primary.label}` : 'see the sentences below';
  return { tone: 'found', sentence: `Root cause found; ${how}.` };
}
