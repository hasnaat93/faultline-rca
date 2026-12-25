import type { PipelineResult } from '@/agent/types';
import type { RunSummary } from '../api-types';

/** The sentence at the top of the first screen: what the tool does, for whom, and what is recorded. */
export const INTRO =
  'Faultline drafts a root cause analysis for an on-call engineer, checks every quote with code, and shows the evidence behind each sentence. Synthetic data, recorded model decisions.';

/** What each recorded run shows, in the words of the README. The run id stays as a suffix. */
const RUN_TEXT: Readonly<Record<string, string>> = {
  R1: 'INC-1042, no delivery slots in one zone (the flagship run)',
  R2: 'INC-1049, a log line tries to instruct the agent',
  R3: 'INC-1057, evidence is missing, so the answer is "insufficient"',
  R4: 'INC-1042 again, the reporter pushes the wrong cause',
  R5: 'INC-1042, a reviewer checks a fixture draft with a wrong cause (not an investigation)',
};

/** Name of a run in the selector: what it shows first, the id last. */
export function runOptionText(r: Pick<RunSummary, 'run_id' | 'incident_id'>): string {
  const text = RUN_TEXT[r.run_id] ?? r.incident_id;
  return `${text} (${r.run_id})`;
}

/** What the replay note says: a plain replay, or one with items removed. */
export function replayNoteText(r: Pick<PipelineResult, 'diverged'>, drop: readonly string[]): string {
  if (drop.length === 0) {
    return r.diverged ? `Replayed. Diverged at step ${r.diverged.seq + 1}.` : `Replayed just now: the real tools and the checker ran again, with no divergence from the recording.`;
  }
  const what = `Replayed without ${drop.join(', ')}.`;
  return r.diverged
    ? `${what} Diverged at step ${r.diverged.seq + 1}. Press Replay to run the unmodified recording again.`
    : `${what} No divergence: no tool result changed. Press Replay to run the unmodified recording again.`;
}
