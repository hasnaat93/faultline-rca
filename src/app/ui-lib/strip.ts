import type { PipelineResult } from '@/agent/types';
import type { HistoryEntry, ObjectionStatus } from '@/rca/model';
import { RULE_TEXT } from '@/rca/model';
import type { DisplayLabel } from './labels';
import { OBJECTION_TYPE_TEXT } from './labels';

export const CLEAN_TEXT = 'Reviewer approved. The checker changed nothing in this run.';
export const FIXTURE_PHRASE = 'reviewer run on a fixture draft, not an investigation';
export const FIXTURE_LABEL = 'Reviewer run on a fixture draft, not an investigation.';

/** True when the reviewer approved and the checker neither downgraded nor removed anything nor flipped the outcome. */
export function isCleanRun(r: PipelineResult): boolean {
  if (r.mode !== 'investigation' || r.state !== 'completed') return false;
  if (!r.review || r.review.verdict !== 'approve' || !r.check) return false;
  return r.check.counts.downgraded === 0 && r.check.counts.removed === 0 && r.check.outcome_flip === null;
}

/**
 * Names the citations the checker rejected anywhere in the run, or null when every citation held.
 * A rejected citation can leave every label as it was (enough valid support remains), so a run
 * with labels unchanged is not the same as a run where the checker found nothing to reject.
 */
export function rejectedCitationNote(r: PipelineResult): string | null {
  const bad = (r.check?.claims ?? []).flatMap((c) => c.citation_statuses.filter((s) => s !== 'ok'));
  if (bad.length === 0) return null;
  const kinds = [...new Set(bad)].join(', ');
  return `The checker rejected ${bad.length === 1 ? '1 citation' : `${bad.length} citations`} (${kinds}); labels unchanged.`;
}

export interface StripSentence {
  id: string;
  text: string;
  label: DisplayLabel;
}

export type StripReason =
  | { kind: 'checker'; ruleId: string; rule: string; detail: string }
  | { kind: 'reviewer'; objectionId: string; type: string; text: string; status: ObjectionStatus['status'] }
  | { kind: 'revision'; detail: string }
  | { kind: 'none'; text: string };

export interface StripModel {
  kind: 'clean' | 'no_draft' | 'compared';
  /** The primary-cause sentence of the draft (null when the draft has none or no draft exists). */
  draft: StripSentence | null;
  /** The same claim after review and checking. */
  final: (StripSentence & { struck: boolean; relabelled: boolean; reworded: boolean }) | null;
  reason: StripReason | null;
  /** Claim to open in the evidence panel, or null. */
  claimId: string | null;
  /** Sentences other than the primary cause that the checker downgraded or removed. */
  otherChanged: number;
}

function lastChecker(history: readonly HistoryEntry[]): HistoryEntry | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i]!;
    if (h.actor === 'checker') return h;
  }
  return undefined;
}

/**
 * The "Draft versus final" strip: the draft's primary-cause sentence, the same sentence after
 * review and checking, and one reason line. The reason is, in order of preference, the checker
 * rule that fired on it, then a reviewer objection against it, then that it was revised.
 * It never invents a change: with no action on the sentence it says so. An approved run in which
 * the checker rejected a citation without changing a label is shown as a comparison that names it,
 * not as the clean text.
 */
export function buildStrip(r: PipelineResult): StripModel {
  const rejected = isCleanRun(r) ? rejectedCitationNote(r) : null;
  if (isCleanRun(r) && !rejected) return { kind: 'clean', draft: null, final: null, reason: null, claimId: null, otherChanged: 0 };
  if (!r.draft) return { kind: 'no_draft', draft: null, final: null, reason: null, claimId: null, otherChanged: 0 };

  const dPrimary = r.draft.claims.find((c) => c.role === 'primary_cause') ?? null;
  const fPrimary = r.final ? (dPrimary ? r.final.claims.find((c) => c.id === dPrimary.id) : r.final.claims.find((c) => c.role === 'primary_cause')) ?? null : null;
  const anchor = dPrimary ?? fPrimary;
  const otherChanged = (r.final?.claims ?? []).filter((c) => c.status !== 'kept' && c.id !== anchor?.id).length;

  if (!anchor) {
    return { kind: 'compared', draft: null, final: null, reason: null, claimId: null, otherChanged };
  }

  const draft: StripSentence | null = dPrimary ? { id: dPrimary.id, text: dPrimary.text, label: dPrimary.label } : null;
  const final = fPrimary
    ? {
        id: fPrimary.id,
        text: fPrimary.text,
        label: fPrimary.label as DisplayLabel,
        struck: fPrimary.label === 'removed',
        relabelled: dPrimary ? fPrimary.label !== dPrimary.label : false,
        reworded: dPrimary ? fPrimary.text !== dPrimary.text : false,
      }
    : null;

  let reason: StripReason;
  const check = fPrimary ? lastChecker(fPrimary.history) : undefined;
  const objection = r.objections.find((o) => o.claim_id === anchor.id);
  if (check) {
    const ruleId = check.rule ?? '';
    reason = { kind: 'checker', ruleId, rule: check.rule ? RULE_TEXT[check.rule] : check.reason, detail: check.reason };
  } else if (objection) {
    reason = { kind: 'reviewer', objectionId: objection.id, type: OBJECTION_TYPE_TEXT[objection.type], text: objection.text, status: objection.status };
  } else if (final && (final.relabelled || final.reworded)) {
    const rev = fPrimary?.history.find((h) => h.step === 'revision');
    reason = { kind: 'revision', detail: rev?.reason ?? 'The orchestrator revised this sentence.' };
  } else if (rejected) {
    reason = { kind: 'none', text: `Reviewer approved. ${rejected}` };
  } else {
    reason = { kind: 'none', text: 'No reviewer objection and no checker action on this sentence.' };
  }
  return { kind: 'compared', draft, final, reason, claimId: fPrimary ? fPrimary.id : null, otherChanged };
}
