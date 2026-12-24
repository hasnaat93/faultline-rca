import { notImplemented } from '../util/stable';
import type { Evidence } from '../evidence/kinds';
import type {
  Citation,
  CheckedCitation,
  CheckedRca,
  CheckReport,
  Label,
  Objection,
  ObjectionStatus,
  Rca,
  Review,
  RuleId,
} from './model';

/**
 * The deterministic citation checker (docs/plan.md 3.5). Pure: no I/O, never mutates its
 * input, every label change or removal is recorded in `claim.history`.
 */
export interface CheckContext {
  /** Anything that can look up an evidence item by id. `Store` satisfies it. */
  store: { getEvidence(id: string): Evidence | null };
  /**
   * Ids the orchestrator saw in this run (the loop builds it). In review-fixture mode: every id
   * the reviewer saw plus the ids the fixture cites, with `ledgerKind: 'fixture'`.
   * Undefined means "do not apply the seen-in-run rule" (used by the `check_claim` tool).
   */
  ledger?: ReadonlySet<string>;
  ledgerKind: 'orchestrator' | 'fixture';
  /** Ids flagged by the injection scan. Tainted citations count as zero support. */
  taint: ReadonlySet<string>;
  /** The reviewer's own seen ids, for display only (`read_by_reviewer`). Never used for rules. */
  reviewerSeen?: ReadonlySet<string>;
}

export interface ClaimCheckInput {
  label: Label;
  citations: Citation[];
}

export interface ClaimCheck {
  citations: CheckedCitation[];
  /** Distinct `ok` ids. */
  validIds: string[];
  validKinds: string[];
  given: Label;
  result: Label | 'removed';
  rules: RuleId[];
}

/** Citation statuses for one claim, then the label table of docs/plan.md 3.5 for that claim alone (no dependencies). */
export function checkClaim(_input: ClaimCheckInput, _ctx: CheckContext): ClaimCheck {
  return notImplemented('checkClaim');
}

/**
 * Checks a whole RCA: citations, label table, dependency cap in dependency order, outcome flip.
 * With `prior`, claim histories also carry the draft, the reviewer's objections and the
 * revision, so the UI can show "what happened to this sentence" end to end.
 */
export function checkRca(
  _rca: Rca,
  _ctx: CheckContext,
  _prior?: { draft: Rca; review: Review | null },
): { rca: CheckedRca; report: CheckReport } {
  return notImplemented('checkRca');
}

/**
 * addressed = the claim's text, label or citations changed between draft and revised, or the
 * claim was removed (by revision or by the checker). Otherwise unaddressed.
 */
export function objectionStatuses(
  _objections: readonly Objection[],
  _draft: Rca,
  _final: CheckedRca,
): ObjectionStatus[] {
  return notImplemented('objectionStatuses');
}
