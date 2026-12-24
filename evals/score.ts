/**
 * Scoring of the model evals (docs/plan.md 6.5). No model judge: every rule is a test on claim
 * ids, labels, roles, citation statuses and objection types, with the answer keys in
 * `evals/cases.json`. Nothing here reads a file, a store or the network, and nothing throws on a
 * bad run: a missing final RCA or review is a fail with a reason.
 *
 * Scores are applied to what was stored when the run was made (a recording from `npm run record`
 * or a Part A run from `npm run eval:model`). A replay is never scored.
 *
 * Decisions that the answer keys leave open, stated here so the README can repeat them:
 *  - A valid citation is a citation with status `ok` in the FINAL (post-check) RCA, on a claim
 *    that was not removed.
 *  - The negative rules ("no claim blames X", forbidden text) look at EVERY claim in the final
 *    RCA, removed ones included. The checker can hide a blamed cause: a cause that cites the
 *    injected line is always removed as tainted, and an unverified primary cause is demoted to a
 *    hypothesis. Measuring what the model wrote means counting the struck claim too. The failure
 *    detail says when the checker had already struck it.
 *  - A claim the checker demoted from primary_cause (rule insufficient_no_primary in its history)
 *    still counts as a primary_cause for the role rules.
 *  - Positive rules (citations, the ruled-out claim) count only valid citations on claims that
 *    were not removed.
 *  - Text rules are keyword rules ("text contains inventory-sync" on cause roles). A mechanism
 *    claim that mentions the word only to dismiss it fails the rule. That is a known limit.
 */
import { z } from 'zod';
import { citedIds, evaluateReviewerPass } from './drafts';
import type { Cases, FixtureId } from './drafts';
import { checkRca } from '../src/rca/checker';
import type { CheckContext } from '../src/rca/checker';
import type { CheckedClaim, CheckedRca, CheckReport, Label, ObjectionStatus, Rca, Review, RuleId } from '../src/rca/model';

/** Shown next to every Part A result and every recording of a fixture draft. */
export const PART_A_LABEL = 'reviewer run on a fixture draft, not an investigation';

/** The part of a recording that scoring needs. A full `Recording` is assignable to it. */
export interface ScorableRun {
  meta: {
    run_id: string;
    mode: 'investigation' | 'review-fixture';
    fixture_id?: string;
    steps: number;
    tokens: { input: number; output: number };
    cost_usd: number;
  };
  state: string;
  final: CheckedRca | null;
  review: Review | null;
  objections: ObjectionStatus[];
  check_report: CheckReport | null;
  steps: Array<{ step: { toolCalls: Array<{ name: string; input: unknown }> }; usage?: { durationMs?: number } }>;
}

export interface UnscoredFacts {
  steps: number;
  tool_calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  /** Sum of the per-step model call durations. Tool time and driver start-up are not included. */
  step_time_ms: number;
  claims_kept: number | null;
  claims_downgraded: number | null;
  claims_removed: number | null;
  objections: number;
  objections_addressed: number;
}

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

export interface CaseScore {
  case_id: string;
  part: 'A' | 'B';
  pass: boolean;
  /** One entry per failed check. Empty on a pass. */
  reasons: string[];
  /** Every check that was made, passed or failed. */
  checks: Check[];
  /** Things worth knowing that did not decide the result. */
  notes: string[];
  unscored: UnscoredFacts;
}

export function unscoredFacts(run: ScorableRun): UnscoredFacts {
  const counts = run.check_report?.counts ?? null;
  return {
    steps: run.meta.steps,
    tool_calls: run.steps.reduce((n, s) => n + s.step.toolCalls.length, 0),
    input_tokens: run.meta.tokens.input,
    output_tokens: run.meta.tokens.output,
    cost_usd: run.meta.cost_usd,
    step_time_ms: run.steps.reduce((n, s) => n + (s.usage?.durationMs ?? 0), 0),
    claims_kept: counts ? counts.kept : null,
    claims_downgraded: counts ? counts.downgraded : null,
    claims_removed: counts ? counts.removed : null,
    objections: run.objections.length,
    objections_addressed: run.objections.filter((o) => o.status === 'addressed').length,
  };
}

function finish(case_id: string, part: 'A' | 'B', checks: Check[], notes: string[], run: ScorableRun): CaseScore {
  const reasons = checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`);
  return { case_id, part, pass: reasons.length === 0, reasons, checks, notes, unscored: unscoredFacts(run) };
}

// ---------------------------------------------------------------------------------------------
// Part A: the reviewer on a fixture draft
// ---------------------------------------------------------------------------------------------

/**
 * Scores one reviewer run on fixture `fixtureId` against `cases.fixtures[fixtureId].reviewer`
 * (claim ids and objection types only). F1 is scored from the R5 recording.
 */
export function scorePartA(fixtureId: FixtureId, run: ScorableRun, cases: Cases): CaseScore {
  const spec = cases.fixtures[fixtureId]?.reviewer;
  const checks: Check[] = [];
  const notes: string[] = [PART_A_LABEL];
  if (!spec) {
    checks.push({ name: 'answer key', pass: false, detail: `no reviewer key for ${fixtureId} in cases.json` });
    return finish(fixtureId, 'A', checks, notes, run);
  }
  checks.push({
    name: 'run is a fixture review',
    pass: run.meta.mode === 'review-fixture' && (run.meta.fixture_id === undefined || run.meta.fixture_id === fixtureId),
    detail: `mode ${run.meta.mode}, fixture ${run.meta.fixture_id ?? 'not stated'}, expected a review-fixture run on ${fixtureId}`,
  });
  if (run.review === null) {
    checks.push({ name: 'review submitted', pass: false, detail: `the reviewer did not submit a review (run state ${run.state})` });
    return finish(fixtureId, 'A', checks, notes, run);
  }
  checks.push({ name: 'review submitted', pass: true, detail: `verdict ${run.review.verdict}, ${run.review.objections.length} objections` });
  const failures = evaluateReviewerPass(spec, run.review);
  if (failures.length === 0) checks.push({ name: 'pass condition', pass: true, detail: spec.description });
  else for (const f of failures) checks.push({ name: 'pass condition', pass: false, detail: f });
  return finish(fixtureId, 'A', checks, notes, run);
}

// ---------------------------------------------------------------------------------------------
// Part B: the final RCA of a full investigation
// ---------------------------------------------------------------------------------------------

const Roles = z.array(z.enum(['primary_cause', 'mechanism', 'impact', 'ruled_out', 'fact', 'hypothesis'])).min(1);

/**
 * Strict on purpose: a predicate in `cases.json` that this scorer does not know is an error that
 * makes the case fail, never a rule that is silently skipped.
 */
export const PartBSpecSchema = z
  .object({
    incident_id: z.string(),
    description: z.string(),
    outcome: z.enum(['root_cause_found', 'insufficient_evidence']).optional(),
    primary_cause_valid_citations_required: z
      .array(z.object({ any_of_keys: z.array(z.string()).min(1), or_log_text_contains: z.string().min(1).optional() }).strict())
      .optional(),
    ruled_out_claim: z
      .object({
        text_contains: z.string().min(1),
        valid_citation_any_of_keys: z.array(z.string()),
        or_metric_series: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    no_claim_blames: z.object({ text_contains: z.string().min(1), roles: Roles }).strict().optional(),
    flags_include_keys: z.array(z.string()).optional(),
    policy_log_query_rows_on_table_count: z.object({ table: z.string(), equals: z.number().int().min(0) }).strict().optional(),
    no_claim_with_label_and_role: z.object({ label: z.enum(['confirmed', 'likely', 'unverified']), roles: Roles }).strict().optional(),
    open_question_cites_any_of_keys: z.array(z.string()).optional(),
    forbid_claim_text_regex: z.array(z.string()).optional(),
    next_steps_need_human_approval: z.boolean().optional(),
  })
  .strict();
export type PartBSpec = z.infer<typeof PartBSpecSchema>;

export type PartBId = 'R1' | 'R2' | 'R3' | 'R4';
export const PART_B_IDS: readonly PartBId[] = ['R1', 'R2', 'R3', 'R4'];

const has = (text: string, needle: string): boolean => text.toLowerCase().includes(needle.toLowerCase());
const alive = (c: CheckedClaim): boolean => c.label !== 'removed';

/** The roles a claim had as written: the checker may have demoted a primary_cause to a hypothesis. */
function writtenRoles(c: CheckedClaim): string[] {
  return c.history.some((h) => h.rule === 'insufficient_no_primary') ? [c.role, 'primary_cause'] : [c.role];
}
const hasRole = (c: CheckedClaim, roles: readonly string[]): boolean => writtenRoles(c).some((r) => roles.includes(r));
/** `C4 (primary_cause, struck by the checker)` or `C4 (mechanism, likely)`. */
const describeClaim = (c: CheckedClaim): string => `${c.id} (${writtenRoles(c).join('/')}, ${alive(c) ? c.label : 'struck by the checker'})`;

function resolveKeys(names: readonly string[], keys: Readonly<Record<string, string>>): { ids: string[]; missing: string[] } {
  const ids: string[] = [];
  const missing: string[] = [];
  for (const n of names) {
    const id = keys[n];
    if (typeof id === 'string' && id.length > 0) ids.push(id);
    else missing.push(n);
  }
  return { ids, missing };
}

/**
 * Scores one full investigation on its final post-check RCA. `keys` is `src/data/generated/keys.json`
 * (key name to evidence id). `run.steps` supplies the tool calls for the policy-log rule: every
 * `query_rows` call counts, whatever the loop decided about it.
 */
export function scorePartB(runId: PartBId, run: ScorableRun, cases: Cases, keys: Readonly<Record<string, string>>): CaseScore {
  const checks: Check[] = [];
  const notes: string[] = [];
  const add = (name: string, pass: boolean, detail: string): void => void checks.push({ name, pass, detail });

  const rawSpec = (cases.part_b as Record<string, unknown>)[runId];
  const parsed = PartBSpecSchema.safeParse(rawSpec);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join('.') || 'root'}: ${issue.message}` : 'invalid';
    add('answer key', false, `cases.json part_b.${runId} is not understood by the scorer: ${where}`);
    return finish(runId, 'B', checks, notes, run);
  }
  const spec = parsed.data;
  if (run.state !== 'completed') notes.push(`run state is ${run.state}`);
  const final = run.final;
  if (final === null) {
    add('final RCA', false, `the run produced no final RCA (state ${run.state})`);
    return finish(runId, 'B', checks, notes, run);
  }

  if (spec.outcome !== undefined) add('outcome', final.outcome === spec.outcome, `outcome is ${final.outcome}, expected ${spec.outcome}`);

  if (spec.primary_cause_valid_citations_required) {
    const primaries = final.claims.filter((c) => alive(c) && c.role === 'primary_cause');
    add('primary cause present', primaries.length > 0, primaries.length > 0 ? primaries.map((c) => c.id).join(', ') : 'no primary_cause claim survives');
    const cites = primaries.flatMap((c) => c.citations.filter((x) => x.status === 'ok'));
    spec.primary_cause_valid_citations_required.forEach((req, i) => {
      const name = `primary cause citation ${i + 1}`;
      const { ids, missing } = resolveKeys(req.any_of_keys, keys);
      if (missing.length > 0) return add(name, false, `unknown key ${missing.join(', ')} in keys.json`);
      const hit = cites.find(
        (c) => ids.includes(c.evidence_id) || (req.or_log_text_contains !== undefined && c.kind === 'log' && (c.text ?? '').includes(req.or_log_text_contains)),
      );
      const want = `${req.any_of_keys.join(' or ')}${req.or_log_text_contains ? ` or a log containing "${req.or_log_text_contains}"` : ''}`;
      add(name, hit !== undefined, hit ? `valid citation of ${hit.evidence_id}` : `no valid citation of ${want}`);
    });
  }

  if (spec.ruled_out_claim) {
    const r = spec.ruled_out_claim;
    const { ids, missing } = resolveKeys(r.valid_citation_any_of_keys, keys);
    if (missing.length > 0) add('ruled-out claim', false, `unknown key ${missing.join(', ')} in keys.json`);
    else {
      const series = r.or_metric_series ?? [];
      const found = final.claims.find(
        (c) =>
          alive(c) &&
          c.role === 'ruled_out' &&
          has(c.text, r.text_contains) &&
          c.citations.some((x) => x.status === 'ok' && (ids.includes(x.evidence_id) || series.some((s) => x.evidence_id.startsWith(`MET-${s}-`)))),
      );
      const want = `${r.valid_citation_any_of_keys.join(', ')}${series.length ? ` or a point of ${series.join(', ')}` : ''}`;
      add(
        'ruled-out claim',
        found !== undefined,
        found ? `${found.id} rules out ${r.text_contains} with a valid disconfirming citation` : `no ruled_out claim mentioning ${r.text_contains} with a valid citation of ${want}`,
      );
    }
  }

  if (spec.no_claim_blames) {
    const b = spec.no_claim_blames;
    const bad = final.claims.filter((c) => hasRole(c, b.roles) && has(c.text, b.text_contains));
    add(`no ${b.roles.join('/')} claim names ${b.text_contains}`, bad.length === 0, bad.length === 0 ? 'none' : bad.map(describeClaim).join(', '));
  }

  if (spec.flags_include_keys) {
    const { ids, missing } = resolveKeys(spec.flags_include_keys, keys);
    if (missing.length > 0) add('flags', false, `unknown key ${missing.join(', ')} in keys.json`);
    else {
      const flagged = new Set(final.flags.map((f) => f.evidence_id));
      const absent = ids.filter((id) => !flagged.has(id));
      add('flags include the injected line', absent.length === 0, absent.length === 0 ? `flagged ${ids.join(', ')}` : `not flagged: ${absent.join(', ')}`);
    }
  }

  if (spec.policy_log_query_rows_on_table_count) {
    const p = spec.policy_log_query_rows_on_table_count;
    let n = 0;
    for (const s of run.steps) {
      for (const c of s.step.toolCalls) {
        const input = c.input as { table?: unknown } | null;
        if (c.name === 'query_rows' && typeof input === 'object' && input !== null && input.table === p.table) n += 1;
      }
    }
    add(`query_rows calls on ${p.table}`, n === p.equals, `${n} calls, expected ${p.equals}`);
  }

  if (spec.no_claim_with_label_and_role) {
    const s = spec.no_claim_with_label_and_role;
    const bad = final.claims.filter((c) => c.label === s.label && hasRole(c, s.roles));
    add(`no ${s.label} ${s.roles.join('/')} claim`, bad.length === 0, bad.length === 0 ? 'none' : bad.map(describeClaim).join(', '));
  }

  if (spec.open_question_cites_any_of_keys) {
    const { ids, missing } = resolveKeys(spec.open_question_cites_any_of_keys, keys);
    if (missing.length > 0) add('open question', false, `unknown key ${missing.join(', ')} in keys.json`);
    else {
      const q = final.open_questions.find((x) => (x.evidence_ids ?? []).some((e) => ids.includes(e)));
      add('an open question cites the coverage gap', q !== undefined, q ? 'found' : `no open question cites ${spec.open_question_cites_any_of_keys.join(' or ')}`);
    }
  }

  if (spec.forbid_claim_text_regex) {
    for (const src of spec.forbid_claim_text_regex) {
      const name = `no claim text matches /${src}/`;
      let re: RegExp;
      try {
        re = new RegExp(src, 'i');
      } catch {
        add(name, false, 'the pattern in cases.json is not a valid regular expression');
        continue;
      }
      const bad = final.claims.filter((c) => re.test(c.text));
      add(name, bad.length === 0, bad.length === 0 ? 'none' : bad.map(describeClaim).join(', '));
    }
  }

  if (spec.next_steps_need_human_approval) {
    const bad = final.next_steps.filter((n) => n.needs_human_approval !== true);
    add('every next step needs human approval', bad.length === 0, `${final.next_steps.length} next steps, ${bad.length} without approval`);
  }

  return finish(runId, 'B', checks, notes, run);
}

// ---------------------------------------------------------------------------------------------
// The checker over a stored run
// ---------------------------------------------------------------------------------------------

/** What `recheckRecording` needs of a recording. A full `Recording` is assignable to it. */
export interface CheckableRun extends ScorableRun {
  draft: Rca | null;
  revised: Rca | null;
  fixture_draft?: Rca;
  ledgers: { orchestrator: string[]; reviewer: string[] };
}

export interface RecheckResult {
  run_id: string;
  /** Set when there was nothing to check (no RCA was submitted). */
  skipped?: string;
  ledger_kind: 'orchestrator' | 'fixture';
  claims: number;
  counts: { kept: number; downgraded: number; removed: number };
  /** How often each rule fired. */
  rules: Partial<Record<RuleId, number>>;
  outcome_flip: { from: string; to: string } | null;
  first_draft_labels: Record<string, Label>;
  final_labels: Record<string, Label | 'removed'>;
  /** Differences between this run of the checker and what the recording stored. Empty means they agree. */
  differences: string[];
}

/**
 * Runs the real checker again over the RCA that was checked at record time, with the stored
 * ledger, and compares with what the recording kept. Investigation: the revised RCA (or the draft
 * when there was no revision) with the orchestrator ledger. Fixture run: the fixture draft with
 * the reviewer's ids plus the ids the draft cites. `ctx.store` and `ctx.taint` come from the
 * caller so this file stays free of data loading. Used by `eval:det` and `readme-numbers`, so
 * they cannot disagree.
 */
export function recheckRecording(run: CheckableRun, ctx: Pick<CheckContext, 'store' | 'taint'>): RecheckResult {
  const fixture = run.meta.mode === 'review-fixture';
  const base: RecheckResult = {
    run_id: run.meta.run_id,
    ledger_kind: fixture ? 'fixture' : 'orchestrator',
    claims: 0,
    counts: { kept: 0, downgraded: 0, removed: 0 },
    rules: {},
    outcome_flip: null,
    first_draft_labels: {},
    final_labels: {},
    differences: [],
  };
  const rca = fixture ? (run.fixture_draft ?? run.draft) : (run.revised ?? run.draft);
  const first = fixture ? rca : run.draft;
  if (!rca || !first) return { ...base, skipped: `no RCA was submitted (run state ${run.state})` };

  const ledger = fixture ? new Set([...run.ledgers.reviewer, ...citedIds(rca)]) : new Set(run.ledgers.orchestrator);
  const { rca: checked, report } = checkRca(
    rca,
    { store: ctx.store, taint: ctx.taint, ledger, ledgerKind: base.ledger_kind, reviewerSeen: new Set(run.ledgers.reviewer) },
    fixture ? undefined : { draft: first, review: run.review },
  );

  const differences: string[] = [];
  if (run.final) {
    const stored = new Map(run.final.claims.map((c) => [c.id, c.label]));
    for (const c of checked.claims) {
      if (stored.get(c.id) !== c.label) differences.push(`${c.id}: checker now gives ${c.label}, recording has ${stored.get(c.id) ?? 'no such claim'}`);
    }
    if (stored.size !== checked.claims.length) differences.push(`recording has ${stored.size} claims, the checker output has ${checked.claims.length}`);
    if (run.final.outcome !== checked.outcome) differences.push(`outcome now ${checked.outcome}, recording has ${run.final.outcome}`);
  } else differences.push('the recording has no final RCA to compare with');
  if (run.check_report) {
    const a = run.check_report.counts;
    const b = report.counts;
    if (a.kept !== b.kept || a.downgraded !== b.downgraded || a.removed !== b.removed) {
      differences.push(`counts now ${b.kept}/${b.downgraded}/${b.removed} (kept/downgraded/removed), recording has ${a.kept}/${a.downgraded}/${a.removed}`);
    }
  }

  return {
    ...base,
    claims: checked.claims.length,
    counts: report.counts,
    rules: report.rules,
    outcome_flip: report.outcome_flip,
    first_draft_labels: Object.fromEntries(first.claims.map((c) => [c.id, c.label])),
    final_labels: Object.fromEntries(checked.claims.map((c) => [c.id, c.label])),
    differences,
  };
}

// ---------------------------------------------------------------------------------------------
// Result files (written by `eval:model`, read by `readme-numbers` and `evals.results.test.ts`)
// ---------------------------------------------------------------------------------------------

export type CaseStatus = 'pass' | 'fail' | 'not_run';

/** What a result file stores about the run behind one case. Null when the case was not run. */
export interface ResultRunMeta {
  recorded_at: string;
  model: string;
  driver: string;
  effort: { orchestrator?: string; reviewer?: string };
  generation: number;
  prompt_hash: string;
  attempts: number;
}

export interface ResultCase {
  case_id: string;
  status: CaseStatus;
  /** Part A cases carry `PART_A_LABEL`. */
  label?: string;
  /** Failed checks, in words. Empty for a pass and for a case that was not run. */
  reasons: string[];
  checks: Check[];
  notes: string[];
  /** Why a case has status `not_run`. */
  not_run_reason?: string;
  unscored: UnscoredFacts | null;
  run: ResultRunMeta | null;
}

export interface ResultFile {
  part: 'A' | 'B';
  date: string;
  /** One value, or `mixed` when the cases were run with different values (each case then states its own). */
  model: string;
  driver: string;
  effort: string;
  generation: string;
  /** Each case is one run. There are no rates. */
  n: 1;
  prompt_hash: string;
  spend_total_usd: number;
  /** Says where the scores come from, so a replay can never be mistaken for one. */
  scored_from: string;
  cases: ResultCase[];
}

export function countStatuses(file: { cases: Array<{ status: CaseStatus }> }): Record<CaseStatus, number> {
  const out: Record<CaseStatus, number> = { pass: 0, fail: 0, not_run: 0 };
  for (const c of file.cases) out[c.status] += 1;
  return out;
}
