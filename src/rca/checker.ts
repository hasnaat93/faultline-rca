import type { Evidence } from '../evidence/kinds';
import { LABEL_RANK, RULE_TEXT } from './model';
import type {
  Citation,
  CheckedCitation,
  CheckedClaim,
  CheckedRca,
  CheckReport,
  CitationStatus,
  Claim,
  HistoryEntry,
  Label,
  Objection,
  ObjectionStatus,
  Outcome,
  Rca,
  Review,
  RuleId,
} from './model';
import { matchQuote, normalize } from './normalize';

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

type Result = Label | 'removed';

/** Rank used for the dependency cap. A removed claim ranks below unverified; capping to it means unverified. */
function rank(r: Result): number {
  return r === 'removed' ? -1 : LABEL_RANK[r];
}

/** The citation status of one citation, first match wins: unknown_id, not_seen, tainted, quote_too_short, quote_missing, ok. */
function checkCitation(c: Citation, ctx: CheckContext): CheckedCitation {
  const base = { evidence_id: c.evidence_id, quote: c.quote, read_by_reviewer: ctx.reviewerSeen?.has(c.evidence_id) ?? false };
  const ev = ctx.store.getEvidence(c.evidence_id);
  if (!ev) return { ...base, status: 'unknown_id', kind: null, text: null, spans: [] };
  const text = normalize(ev.text);
  const shown = { ...base, kind: ev.kind, text };
  if (ctx.ledger && !ctx.ledger.has(c.evidence_id)) return { ...shown, status: 'not_seen', spans: [] };
  if (ctx.taint.has(c.evidence_id)) return { ...shown, status: 'tainted', spans: [] };
  const m = matchQuote(text, c.quote);
  if (!m.ok) return { ...shown, status: m.reason === 'too_short' ? 'quote_too_short' : 'quote_missing', spans: [] };
  return { ...shown, status: 'ok', spans: m.spans };
}

/** Citation statuses for one claim, then the label table of docs/plan.md 3.5 for that claim alone (no dependencies). */
export function checkClaim(input: ClaimCheckInput, ctx: CheckContext): ClaimCheck {
  const citations = input.citations.map((c) => checkCitation(c, ctx));
  const validIds: string[] = [];
  const validKinds: string[] = [];
  for (const c of citations) {
    if (c.status !== 'ok') continue;
    if (!validIds.includes(c.evidence_id)) validIds.push(c.evidence_id);
    if (c.kind && !validKinds.includes(c.kind)) validKinds.push(c.kind);
  }
  const V = validIds.length;
  const K = validKinds.length;
  const given = input.label;
  const rules: RuleId[] = [];
  let result: Result;
  if (given === 'confirmed') {
    if (V >= 2 && K >= 2) result = 'confirmed';
    else if (V >= 1) {
      result = 'likely';
      rules.push('confirmed_needs_two_kinds');
    } else {
      result = 'removed';
      rules.push('no_valid_citation');
    }
  } else if (given === 'likely') {
    if (V >= 1) result = 'likely';
    else {
      result = 'removed';
      rules.push('no_valid_citation');
    }
  } else {
    result = 'unverified';
    if (citations.some((c) => c.status !== 'ok')) rules.push('unverified_stripped');
  }
  return { citations, validIds, validKinds, given, result, rules };
}

// ---- whole RCA ----

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function describeTable(chk: ClaimCheck): string {
  const v = plural(chk.validIds.length, 'valid citation');
  const k = plural(chk.validKinds.length, 'kind');
  return `${v} of ${k}`;
}

function describeInvalid(citations: readonly CheckedCitation[]): string {
  const bad = citations.filter((c) => c.status !== 'ok').map((c) => `${c.evidence_id} (${c.status})`);
  return bad.join(', ');
}

function citationKey(c: { evidence_id: string; quote: string }): string {
  return `${c.evidence_id}\u0000${c.quote}`;
}

function sameCitations(a: readonly Citation[], b: readonly Citation[]): boolean {
  if (a.length !== b.length) return false;
  const ka = a.map(citationKey).sort();
  const kb = b.map(citationKey).sort();
  return ka.every((k, i) => k === kb[i]);
}

/** What changed between the draft's version of a claim and the revised one (text, label or citations only). */
function changes(draft: Claim, revised: Claim): string[] {
  const out: string[] = [];
  if (draft.text !== revised.text) out.push('text changed');
  if (draft.label !== revised.label) out.push(`label ${draft.label} to ${revised.label}`);
  if (!sameCitations(draft.citations, revised.citations)) out.push('citations changed');
  return out;
}

/** Dependency order: every claim after the claims it depends on. Cycles and unknown ids are tolerated. */
function dependencyOrder(claims: readonly Claim[], index: ReadonlyMap<string, number>): number[] {
  const order: number[] = [];
  const state = new Array<number>(claims.length).fill(0); // 0 new, 1 on the stack, 2 done
  const visit = (i: number): void => {
    if (state[i] !== 0) return;
    state[i] = 1;
    for (const d of claims[i]!.depends_on ?? []) {
      const j = index.get(d);
      if (j !== undefined && j !== i) visit(j);
    }
    state[i] = 2;
    order.push(i);
  };
  for (let i = 0; i < claims.length; i++) visit(i);
  return order;
}

/**
 * Checks a whole RCA: citations, label table, dependency cap in dependency order, outcome flip.
 * With `prior`, claim histories also carry the draft, the reviewer's objections and the
 * revision, so the UI can show "what happened to this sentence" end to end.
 */
export function checkRca(
  rcaIn: Rca,
  ctx: CheckContext,
  prior?: { draft: Rca; review: Review | null },
): { rca: CheckedRca; report: CheckReport } {
  const rca = structuredClone(rcaIn);
  const draftClaims = new Map<string, Claim>();
  if (prior) for (const c of prior.draft.claims) if (!draftClaims.has(c.id)) draftClaims.set(c.id, c);

  const n = rca.claims.length;
  const index = new Map<string, number>();
  rca.claims.forEach((c, i) => {
    if (!index.has(c.id)) index.set(c.id, i);
  });

  const checks = rca.claims.map((c) => checkClaim({ label: c.label, citations: c.citations }, ctx));
  const labels: Result[] = checks.map((c) => c.result);
  const roles = rca.claims.map((c) => c.role);
  const ruleLists: RuleId[][] = checks.map((c) => [...c.rules]);
  const check: HistoryEntry[][] = rca.claims.map(() => []);
  const firedRules: Partial<Record<RuleId, number>> = {};

  const record = (i: number, to: Result, rule: RuleId, reason: string): void => {
    const from = labels[i]!;
    check[i]!.push({ step: 'check', actor: 'checker', from, to, reason, rule });
    labels[i] = to;
    if (!ruleLists[i]!.includes(rule)) ruleLists[i]!.push(rule);
  };

  // 1. The label table. Entries are written now but ordered before the later rules.
  checks.forEach((chk, i) => {
    const claim = rca.claims[i]!;
    for (const rule of chk.rules) {
      if (rule === 'confirmed_needs_two_kinds') {
        check[i]!.push({
          step: 'check',
          actor: 'checker',
          from: claim.label,
          to: 'likely',
          reason: `Confirmed needs 2 valid citations of 2 kinds; found ${describeTable(chk)}.`,
          rule,
        });
      } else if (rule === 'no_valid_citation') {
        const bad = describeInvalid(chk.citations);
        check[i]!.push({
          step: 'check',
          actor: 'checker',
          from: claim.label,
          to: 'removed',
          reason: bad ? `No valid citation. Not counted: ${bad}.` : 'No citations were given.',
          rule,
        });
      } else if (rule === 'unverified_stripped') {
        check[i]!.push({
          step: 'check',
          actor: 'checker',
          from: 'unverified',
          to: 'unverified',
          reason: `Invalid citations do not count: ${describeInvalid(chk.citations)}.`,
          rule,
        });
      }
    }
  });

  const capByDependencies = (): void => {
    // Labels only go down, so repeating until nothing changes ends, and it equals one pass in
    // dependency order on a graph without cycles.
    for (let pass = 0; pass <= n; pass++) {
      let changed = false;
      for (const i of dependencyOrder(rca.claims, index)) {
        if (labels[i] === 'removed') continue;
        let weakest: Result | null = null;
        let weakestId = '';
        for (const d of rca.claims[i]!.depends_on ?? []) {
          const j = index.get(d);
          if (j === undefined || j === i) continue;
          if (weakest === null || rank(labels[j]!) < rank(weakest)) {
            weakest = labels[j]!;
            weakestId = d;
          }
        }
        if (weakest === null) continue;
        const cap: Label = weakest === 'removed' ? 'unverified' : weakest;
        if (rank(labels[i]!) > LABEL_RANK[cap]) {
          const why = weakest === 'removed' ? `${weakestId}, which was removed` : `${weakestId}, which is ${weakest}`;
          record(i, cap, 'dependency_cap', `Depends on ${why}; capped at ${cap}.`);
          changed = true;
        }
      }
      if (!changed) break;
    }
  };

  const applyInsufficientRules = (): void => {
    for (let i = 0; i < n; i++) {
      if (labels[i] === 'removed') continue;
      if (roles[i] === 'primary_cause') {
        const to: Label = 'unverified';
        const from = labels[i]!;
        roles[i] = 'hypothesis';
        check[i]!.push({
          step: 'check',
          actor: 'checker',
          from,
          to,
          reason: 'Outcome is insufficient_evidence: role primary_cause changed to hypothesis, label capped at unverified.',
          rule: 'insufficient_no_primary',
        });
        labels[i] = to;
        if (!ruleLists[i]!.includes('insufficient_no_primary')) ruleLists[i]!.push('insufficient_no_primary');
      } else if (roles[i] === 'hypothesis' && labels[i] !== 'unverified') {
        record(i, 'unverified', 'insufficient_hypothesis_cap', 'Outcome is insufficient_evidence: a hypothesis is capped at unverified.');
      }
    }
  };

  // 2. Outcome as given, dependency cap, outcome flip.
  let outcome: Outcome = rca.outcome;
  const givenOutcome = outcome;
  let outcomeFlip: CheckedRca['outcome_flip'];
  if (outcome === 'insufficient_evidence') applyInsufficientRules();
  capByDependencies();
  if (outcome === 'root_cause_found') {
    const failed: string[] = [];
    let supported = 0;
    for (let i = 0; i < n; i++) {
      if (roles[i] !== 'primary_cause') continue;
      if (labels[i] === 'unverified' || labels[i] === 'removed') failed.push(`${rca.claims[i]!.id} (${labels[i]})`);
      else supported++;
    }
    // A root cause needs a primary cause that survived: none given counts the same as none left.
    if (failed.length > 0 || supported === 0) {
      outcome = 'insufficient_evidence';
      outcomeFlip = {
        from: givenOutcome,
        to: outcome,
        reason:
          failed.length > 0
            ? `The primary cause did not survive checking: ${failed.join(', ')}. ${RULE_TEXT.outcome_flip}`
            : `No claim is the primary cause. ${RULE_TEXT.outcome_flip}`,
      };
      firedRules.outcome_flip = 1;
      applyInsufficientRules();
      capByDependencies();
    }
  }

  // 3. Assemble.
  let kept = 0;
  let downgraded = 0;
  let removed = 0;
  const reportClaims: CheckReport['claims'] = [];
  const claims: CheckedClaim[] = rca.claims.map((claim, i) => {
    const chk = checks[i]!;
    const final = labels[i]!;
    const status: CheckedClaim['status'] = final === 'removed' ? 'removed' : rank(final) < LABEL_RANK[claim.label] ? 'downgraded' : 'kept';
    if (status === 'kept') kept++;
    else if (status === 'downgraded') downgraded++;
    else removed++;
    for (const r of ruleLists[i]!) firedRules[r] = (firedRules[r] ?? 0) + 1;

    const history: HistoryEntry[] = [];
    if (prior) {
      const d = draftClaims.get(claim.id);
      if (d) {
        history.push({ step: 'draft', actor: 'orchestrator', from: null, to: d.label, reason: 'Claim drafted.' });
        for (const o of prior.review?.objections ?? []) {
          if (o.claim_id !== claim.id) continue;
          history.push({
            step: 'review',
            actor: 'reviewer',
            from: d.label,
            to: d.label,
            reason: `Objection (${o.type}): ${o.text}`,
            objectionId: o.id,
          });
        }
        const ch = changes(d, claim);
        if (ch.length > 0) {
          history.push({ step: 'revision', actor: 'orchestrator', from: d.label, to: claim.label, reason: `Revised: ${ch.join(', ')}.` });
        }
      } else {
        history.push({ step: 'revision', actor: 'orchestrator', from: null, to: claim.label, reason: 'Claim added in the revision.' });
      }
    }
    history.push(...check[i]!);

    const out: CheckedClaim = {
      id: claim.id,
      text: claim.text,
      role: roles[i]!,
      ...(claim.depends_on ? { depends_on: claim.depends_on } : {}),
      citations: chk.citations,
      given_label: claim.label,
      label: final,
      status,
      history,
    };
    reportClaims.push({
      claim_id: claim.id,
      from: claim.label,
      to: final,
      status,
      rules: [...ruleLists[i]!],
      citation_statuses: chk.citations.map((c): CitationStatus => c.status),
    });
    return out;
  });

  const checked: CheckedRca = {
    outcome,
    summary: rca.summary,
    claims,
    next_steps: rca.next_steps,
    open_questions: rca.open_questions,
    flags: rca.flags,
    ...(outcomeFlip ? { outcome_flip: outcomeFlip } : {}),
  };
  const report: CheckReport = {
    ledger_kind: ctx.ledgerKind,
    counts: { kept, downgraded, removed },
    rules: firedRules,
    claims: reportClaims,
    outcome_flip: outcomeFlip ? { from: outcomeFlip.from, to: outcomeFlip.to } : null,
  };
  return { rca: checked, report };
}

/**
 * addressed = the claim's text, label or citations changed between draft and revised, or the
 * claim was removed (by revision or by the checker). Otherwise unaddressed.
 *
 * "Label" here is the label the orchestrator gave in the revision (`given_label`), not the label
 * after checking: a downgrade by the checker is not the orchestrator answering the objection.
 * An objection on a claim that is not in the draft cannot be addressed.
 */
export function objectionStatuses(objections: readonly Objection[], draft: Rca, final: CheckedRca): ObjectionStatus[] {
  const draftClaims = new Map<string, Claim>();
  for (const c of draft.claims) if (!draftClaims.has(c.id)) draftClaims.set(c.id, c);
  const finalClaims = new Map<string, CheckedClaim>();
  for (const c of final.claims) if (!finalClaims.has(c.id)) finalClaims.set(c.id, c);

  return objections.map((o): ObjectionStatus => {
    const d = draftClaims.get(o.claim_id);
    const f = finalClaims.get(o.claim_id);
    let addressed = false;
    if (d) {
      if (!f || f.label === 'removed') addressed = true;
      else
        addressed =
          d.text !== f.text || d.label !== f.given_label || !sameCitations(d.citations, f.citations.map((c) => ({ evidence_id: c.evidence_id, quote: c.quote })));
    }
    return { ...o, status: addressed ? 'addressed' : 'unaddressed' };
  });
}
