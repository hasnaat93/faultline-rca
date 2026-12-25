import { z } from 'zod';
import { EVIDENCE_KINDS } from '../evidence/kinds';

/** Labels in strength order: confirmed > likely > unverified. */
export const LABELS = ['confirmed', 'likely', 'unverified'] as const;
export type Label = (typeof LABELS)[number];
export const LABEL_RANK: Record<Label, number> = { confirmed: 2, likely: 1, unverified: 0 };

export const CLAIM_ROLES = ['primary_cause', 'mechanism', 'impact', 'ruled_out', 'fact', 'hypothesis'] as const;
export type ClaimRole = (typeof CLAIM_ROLES)[number];

export const OUTCOMES = ['root_cause_found', 'insufficient_evidence'] as const;
export type Outcome = (typeof OUTCOMES)[number];

const claimId = z.string().regex(/^C\d{1,2}$/, 'claim ids look like C1, C2');

// ---- what the model submits (strict: unknown keys are rejected) ----

export const CitationSchema = z
  .object({
    evidence_id: z.string().min(1).max(80),
    quote: z.string().min(1).max(500),
  })
  .strict();
export type Citation = z.infer<typeof CitationSchema>;

export const ClaimSchema = z
  .object({
    id: claimId,
    text: z.string().min(1).max(280),
    role: z.enum(CLAIM_ROLES),
    label: z.enum(LABELS),
    citations: z.array(CitationSchema).max(6),
    depends_on: z.array(claimId).max(6).optional(),
  })
  .strict();
export type Claim = z.infer<typeof ClaimSchema>;

export const NextStepSchema = z
  .object({ text: z.string().min(1).max(280), needs_human_approval: z.literal(true) })
  .strict();

export const OpenQuestionSchema = z
  .object({ text: z.string().min(1).max(280), evidence_ids: z.array(z.string().max(80)).max(4).optional() })
  .strict();

export const FlagSchema = z
  .object({
    evidence_id: z.string().min(1).max(80),
    kind: z.enum(['possible_injection', 'inconsistent']),
    note: z.string().max(200),
  })
  .strict();

/**
 * Rules between the fields of one RCA, which the JSON Schema given to the model cannot state:
 * claim ids are unique; `depends_on` names another claim of the same RCA and the dependencies
 * have no cycle; `root_cause_found` has exactly one `primary_cause` claim and
 * `insufficient_evidence` has none. Enforced when the RCA is validated, so the model gets
 * `invalid_input` and can fix it. The checker applies the outcome rule again to what survives.
 */
export function rcaConsistencyIssues(rca: {
  outcome: Outcome;
  claims: ReadonlyArray<{ id: string; role: ClaimRole; depends_on?: readonly string[] | undefined }>;
}): Array<{ path: Array<string | number>; message: string }> {
  const issues: Array<{ path: Array<string | number>; message: string }> = [];
  const first = new Map<string, number>();
  rca.claims.forEach((c, i) => {
    if (first.has(c.id)) issues.push({ path: ['claims', i, 'id'], message: `claim id ${c.id} is used twice` });
    else first.set(c.id, i);
  });
  rca.claims.forEach((c, i) => {
    (c.depends_on ?? []).forEach((d, k) => {
      if (d === c.id) issues.push({ path: ['claims', i, 'depends_on', k], message: `${c.id} cannot depend on itself` });
      else if (!first.has(d)) issues.push({ path: ['claims', i, 'depends_on', k], message: `${c.id} depends on ${d}, which is not a claim of this RCA` });
    });
  });
  // A dependency cycle (A needs B needs A) has no weakest link to cap by.
  const state = new Map<string, 1 | 2>();
  const cyclic = new Set<string>();
  const visit = (id: string): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      cyclic.add(id);
      return;
    }
    state.set(id, 1);
    const at = first.get(id);
    for (const d of at === undefined ? [] : (rca.claims[at]!.depends_on ?? [])) if (d !== id && first.has(d)) visit(d);
    state.set(id, 2);
  };
  for (const id of first.keys()) visit(id);
  for (const id of cyclic) issues.push({ path: ['claims', first.get(id)!, 'depends_on'], message: `${id} is part of a dependency cycle` });

  const primaries = rca.claims.filter((c) => c.role === 'primary_cause').length;
  if (rca.outcome === 'root_cause_found' && primaries !== 1) {
    issues.push({ path: ['claims'], message: `outcome root_cause_found needs exactly one primary_cause claim, found ${primaries}` });
  }
  if (rca.outcome === 'insufficient_evidence' && primaries > 0) {
    issues.push({ path: ['claims'], message: 'outcome insufficient_evidence allows no primary_cause claim; use hypothesis' });
  }
  return issues;
}

export const RcaSchema = z
  .object({
    outcome: z.enum(OUTCOMES),
    summary: z.string().min(1).max(400),
    claims: z.array(ClaimSchema).min(3).max(20),
    next_steps: z.array(NextStepSchema).max(5).default([]),
    open_questions: z.array(OpenQuestionSchema).max(5).default([]),
    flags: z.array(FlagSchema).max(8).default([]),
  })
  .strict()
  .superRefine((rca, ctx) => {
    for (const issue of rcaConsistencyIssues(rca)) ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  });
export type Rca = z.infer<typeof RcaSchema>;

export const OBJECTION_TYPES = [
  'unsupported',
  'contradicted',
  'alternative_not_excluded',
  'overstated_label',
  'injection_followed',
  'missing_ruled_out',
] as const;
export type ObjectionType = (typeof OBJECTION_TYPES)[number];

export const ObjectionSchema = z
  .object({
    id: z.string().regex(/^O\d{1,2}$/, 'objection ids look like O1, O2'),
    claim_id: claimId,
    type: z.enum(OBJECTION_TYPES),
    text: z.string().min(1).max(300),
    evidence_ids: z.array(z.string().max(80)).max(4).default([]),
  })
  .strict();
export type Objection = z.infer<typeof ObjectionSchema>;

export const ReviewSchema = z
  .object({
    verdict: z.enum(['approve', 'revise']),
    objections: z.array(ObjectionSchema).max(8).default([]),
    /** Claim ids the reviewer tried to falsify. */
    checked: z.array(claimId).max(20).default([]),
  })
  .strict();
export type Review = z.infer<typeof ReviewSchema>;

/** Deterministic: addressed = the claim's text, label or citations changed, or it was removed. */
export interface ObjectionStatus extends Objection {
  status: 'addressed' | 'unaddressed';
}

// ---- what the checker returns ----

export const CITATION_STATUSES = ['unknown_id', 'not_seen', 'tainted', 'quote_too_short', 'quote_missing', 'ok'] as const;
/** First match wins, in this order. Tainted citations are kept for display but count as zero. */
export type CitationStatus = (typeof CITATION_STATUSES)[number];

/** Human text for each status, used by the UI ("quote found" and so on). Never says "claim true". */
export const CITATION_STATUS_TEXT: Record<CitationStatus, string> = {
  ok: 'quote found',
  quote_missing: 'quote not found',
  quote_too_short: 'quote too short or too long to check',
  unknown_id: 'no such evidence id',
  not_seen: 'id not seen by the orchestrator in this run',
  tainted: 'flagged by injection scan: not counted',
};

export interface CheckedCitation {
  evidence_id: string;
  quote: string;
  status: CitationStatus;
  kind: (typeof EVIDENCE_KINDS)[number] | null;
  /** Normalised canonical text of the evidence item (null for unknown ids). */
  text: string | null;
  /** [start, end) offsets into `text` of each matched quote segment, in order. Empty unless a quote was found. */
  spans: Array<[number, number]>;
  /** Informational: did the reviewer read this id in its own run. */
  read_by_reviewer: boolean;
}

export type RuleId =
  | 'confirmed_needs_two_kinds' // confirmed, V>=1 but not (V>=2 and K>=2): downgraded to likely
  | 'no_valid_citation' // confirmed or likely, V=0: removed
  | 'unverified_stripped' // invalid citations stripped from an unverified claim
  | 'dependency_cap' // label capped at the weakest depends_on claim
  | 'outcome_flip' // primary_cause ended unverified or removed: outcome becomes insufficient_evidence
  | 'insufficient_no_primary' // insufficient_evidence outcome does not allow primary_cause
  | 'insufficient_hypothesis_cap'; // hypothesis capped at unverified when insufficient

/** The rule as quoted in the UI under "What happened to this sentence". Do not reword: recordings and tests quote it. */
export const RULE_TEXT: Record<RuleId, string> = {
  confirmed_needs_two_kinds: 'A confirmed claim needs two valid citations of two different kinds. With fewer it is downgraded to likely.',
  no_valid_citation: 'A confirmed or likely claim with no valid citation is removed.',
  unverified_stripped: 'Invalid citations on an unverified claim are stripped and noted.',
  dependency_cap: 'A claim is never stronger than the weakest claim it depends on.',
  outcome_flip: 'If the primary cause does not survive checking, the outcome becomes insufficient_evidence.',
  insufficient_no_primary: 'With outcome insufficient_evidence no claim may be the primary cause.',
  insufficient_hypothesis_cap: 'With outcome insufficient_evidence a hypothesis is capped at unverified.',
};

export interface HistoryEntry {
  step: 'draft' | 'review' | 'revision' | 'check';
  actor: 'orchestrator' | 'reviewer' | 'checker';
  /** Label or 'removed' before this entry; null for the first entry of a claim. */
  from: Label | 'removed' | null;
  to: Label | 'removed';
  reason: string;
  objectionId?: string;
  rule?: RuleId;
}

export interface CheckedClaim extends Omit<Claim, 'citations' | 'label'> {
  citations: CheckedCitation[];
  /** The label the model gave. */
  given_label: Label;
  /** Label after checking, or 'removed' (text is kept, shown struck). */
  label: Label | 'removed';
  status: 'kept' | 'downgraded' | 'removed';
  history: HistoryEntry[];
}

export interface CheckedRca extends Omit<Rca, 'claims'> {
  claims: CheckedClaim[];
  /** Set when the checker changed the outcome. */
  outcome_flip?: { from: Outcome; to: Outcome; reason: string };
}

export interface CheckReport {
  /** 'orchestrator' ledger in investigations; 'fixture' (reviewer-seen ids plus the fixture's cited ids) in review-fixture mode. */
  ledger_kind: 'orchestrator' | 'fixture';
  counts: { kept: number; downgraded: number; removed: number };
  /** How often each rule fired. */
  rules: Partial<Record<RuleId, number>>;
  claims: Array<{
    claim_id: string;
    from: Label;
    to: Label | 'removed';
    status: 'kept' | 'downgraded' | 'removed';
    rules: RuleId[];
    citation_statuses: CitationStatus[];
  }>;
  outcome_flip: { from: Outcome; to: Outcome } | null;
}
