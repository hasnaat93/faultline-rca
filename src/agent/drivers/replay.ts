import type { Recording, RecordedStep } from '../recording';
import type { Divergence, Driver, Role, StepRequest, StepResponse, ToolResultRecord } from '../types';
import { DriverError } from '../types';

/**
 * Returns recorded model decisions keyed by global `seq`. Checks the role (and phase) match;
 * after each step's tool results it compares their hashes with the recorded hashes, by call id.
 * A mismatch sets `divergence` (the first one only), every call that differs is flagged, every
 * step from the first divergence on is flagged, and replay continues.
 *
 * `list_sources` returns per-table row counts, so it differs at the first step that calls it
 * whichever row was dropped. That call is still flagged as differing, but it does not say where
 * the dropped row was used. The reported divergence, and the step flags that follow it, start at
 * the first other call whose result differs. Only when `list_sources` is the one call that
 * differs is it the reported divergence, and then no step is flagged as coming after it. A missing step or a role
 * mismatch throws `DriverError('diverged_unrecoverable')`.
 *
 * Only the model's decisions are replayed. The recording is never mutated and none of its objects
 * is handed out: recordings are static imports shared across requests.
 */
export interface ReplayDriver extends Driver {
  readonly name: 'replay';
  /** The first divergence, or null while every result matched. */
  readonly divergence: Divergence | null;
  /** True for the step that first diverged and every later step. The loop sets `TraceStep.afterDivergence` from it. */
  afterDivergence(seq: number): boolean;
  /** True when call `callId` of step `seq` had a different result from the recording (or no counterpart). */
  isCallDiverged(seq: number, callId: string): boolean;
}

/** What the loop needs to flag trace steps. A type guard, so the loop does not depend on this module's factory. */
export type DivergenceReporter = Pick<ReplayDriver, 'afterDivergence' | 'isCallDiverged'>;

export function isDivergenceReporter(d: unknown): d is DivergenceReporter {
  const x = d as Partial<DivergenceReporter> | null;
  return !!x && typeof x.afterDivergence === 'function' && typeof x.isCallDiverged === 'function';
}

/** The tool whose result is a table of counts that every dropped row changes. */
const COUNTS_TOOL = 'list_sources';

export function createReplayDriver(recording: Recording): ReplayDriver {
  const bySeq = new Map<number, RecordedStep>();
  for (const s of recording.steps) {
    if (bySeq.has(s.seq)) throw new Error(`recording has two steps with seq ${s.seq}`);
    bySeq.set(s.seq, s);
  }
  let divergence: Divergence | null = null;
  /** True while `divergence` is a `list_sources` call, which a divergence of any other tool replaces. */
  let countsOnly = false;
  const divergedCalls = new Map<number, Set<string>>();

  const mark = (seq: number, callId: string): void => {
    let set = divergedCalls.get(seq);
    if (!set) divergedCalls.set(seq, (set = new Set()));
    set.add(callId);
  };

  return {
    name: 'replay',
    get divergence() {
      return divergence;
    },
    afterDivergence(seq: number): boolean {
      return divergence !== null && !countsOnly && seq >= divergence.seq;
    },
    isCallDiverged(seq: number, callId: string): boolean {
      return divergedCalls.get(seq)?.has(callId) ?? false;
    },
    async nextStep(req: StepRequest): Promise<StepResponse> {
      const rec = bySeq.get(req.seq);
      if (!rec) throw new DriverError('diverged_unrecoverable', `replay: no recorded step at seq ${req.seq}`);
      if (rec.role !== req.role || rec.phase !== req.phase) {
        throw new DriverError(
          'diverged_unrecoverable',
          `replay: step ${req.seq} was recorded for ${rec.role}/${rec.phase}, asked for ${req.role}/${req.phase}`,
        );
      }
      return { step: structuredClone(rec.step), usage: structuredClone(rec.usage) };
    },
    onToolResults(seq: number, role: Role, results: ToolResultRecord[]): void {
      const rec = bySeq.get(seq);
      if (!rec) return;
      const recorded = new Map(rec.tool_results.map((r) => [r.call_id, r]));
      const seen = new Set<string>();
      const note = (callId: string, tool: string, expectedHash: string, actualHash: string): void => {
        mark(seq, callId);
        if (divergence === null || (countsOnly && tool !== COUNTS_TOOL)) {
          divergence = { seq, role, tool, expectedHash, actualHash };
          countsOnly = tool === COUNTS_TOOL;
        }
      };
      for (const r of results) {
        seen.add(r.callId);
        const want = recorded.get(r.callId);
        if (!want) note(r.callId, r.name, '', r.hash);
        else if (want.hash !== r.hash) note(r.callId, r.name, want.hash, r.hash);
      }
      for (const want of rec.tool_results) {
        if (!seen.has(want.call_id)) note(want.call_id, want.name, want.hash, '');
      }
    },
  };
}
