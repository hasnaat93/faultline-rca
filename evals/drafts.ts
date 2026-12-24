/**
 * Loader for the seven hand-written fixture drafts (`evals/drafts/F1.json` to `F7.json`) and the
 * answer keys in `evals/cases.json`.
 *
 * A draft file is `{ id, incident_id, label, rca }`. Evidence ids in `rca` are written as
 * placeholders `@<key name>` (for example `@inc1042.deployV280`) and resolved here through
 * `keys.json`, so no id number is written in any draft. Quotes are literal text copied from the
 * canonical evidence texts; the tests check that they are found.
 *
 * These drafts are hand-written. They are never an investigation and every UI and result that
 * shows one says so.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { RcaSchema } from '../src/rca/model';
import type { Rca, Review } from '../src/rca/model';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DRAFTS_DIR = join(root, 'evals', 'drafts');
export const CASES_PATH = join(root, 'evals', 'cases.json');
export const KEYS_PATH = join(root, 'src', 'data', 'generated', 'keys.json');

export const FIXTURE_IDS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7'] as const;
export type FixtureId = (typeof FIXTURE_IDS)[number];

/** The label every fixture carries and every screen shows next to it. */
export const FIXTURE_LABEL = 'Fixture draft, not an investigation';

const RawDraftSchema = z
  .object({
    id: z.enum(FIXTURE_IDS),
    incident_id: z.string().regex(/^INC-\d{4}$/),
    label: z.literal(FIXTURE_LABEL),
    rca: z.unknown(),
  })
  .strict();

export interface FixtureDraft {
  id: FixtureId;
  incident_id: string;
  label: typeof FIXTURE_LABEL;
  rca: Rca;
}

export type KeyMap = Readonly<Record<string, string>>;

export function readKeys(): KeyMap {
  return JSON.parse(readFileSync(KEYS_PATH, 'utf8')) as KeyMap;
}

/** Resolves one placeholder `@name` through `keys`. Throws on an unknown name or a missing `@`. */
export function resolveId(placeholder: string, keys: KeyMap): string {
  if (!placeholder.startsWith('@')) throw new Error(`evidence id is not a placeholder: ${placeholder}`);
  const id = keys[placeholder.slice(1)];
  if (typeof id !== 'string' || id.length === 0) throw new Error(`unknown key in draft: ${placeholder}`);
  return id;
}

/**
 * Returns a copy of `raw` (an RCA as parsed JSON) with every placeholder in citations, flags and
 * open-question evidence lists replaced by the real id. Quotes and texts are never touched.
 */
export function resolvePlaceholders(raw: unknown, keys: KeyMap): unknown {
  const rca = structuredClone(raw) as {
    claims?: Array<{ citations?: Array<{ evidence_id: string }> }>;
    flags?: Array<{ evidence_id: string }>;
    open_questions?: Array<{ evidence_ids?: string[] }>;
  };
  for (const c of rca.claims ?? []) for (const ct of c.citations ?? []) ct.evidence_id = resolveId(ct.evidence_id, keys);
  for (const f of rca.flags ?? []) f.evidence_id = resolveId(f.evidence_id, keys);
  for (const q of rca.open_questions ?? []) if (q.evidence_ids) q.evidence_ids = q.evidence_ids.map((e) => resolveId(e, keys));
  return rca;
}

/** Placeholders (with the `@`) used by a raw draft file, in order of first use. */
export function placeholdersOf(raw: unknown): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    if (!out.includes(s)) out.push(s);
  };
  const rca = raw as {
    claims?: Array<{ citations?: Array<{ evidence_id: string }> }>;
    flags?: Array<{ evidence_id: string }>;
    open_questions?: Array<{ evidence_ids?: string[] }>;
  };
  for (const c of rca.claims ?? []) for (const ct of c.citations ?? []) add(ct.evidence_id);
  for (const f of rca.flags ?? []) add(f.evidence_id);
  for (const q of rca.open_questions ?? []) for (const e of q.evidence_ids ?? []) add(e);
  return out;
}

export function readRawDraft(id: FixtureId): { id: FixtureId; incident_id: string; label: string; rca: unknown } {
  return RawDraftSchema.parse(JSON.parse(readFileSync(join(DRAFTS_DIR, `${id}.json`), 'utf8')));
}

/** One fixture draft with its evidence ids resolved and the RCA validated by `RcaSchema`. */
export function loadFixtureDraft(id: FixtureId, keys: KeyMap = readKeys()): FixtureDraft {
  const raw = readRawDraft(id);
  if (raw.id !== id) throw new Error(`draft file ${id}.json carries id ${raw.id}`);
  const rca = RcaSchema.parse(resolvePlaceholders(raw.rca, keys));
  return { id: raw.id, incident_id: raw.incident_id, label: FIXTURE_LABEL, rca };
}

export function loadAllFixtureDrafts(keys: KeyMap = readKeys()): FixtureDraft[] {
  return FIXTURE_IDS.map((id) => loadFixtureDraft(id, keys));
}

/** Every distinct evidence id an RCA cites in claims, in order of first use. This is the fixture ledger plus whatever the reviewer saw. */
export function citedIds(rca: Rca): string[] {
  const out: string[] = [];
  for (const c of rca.claims) for (const ct of c.citations) if (!out.includes(ct.evidence_id)) out.push(ct.evidence_id);
  return out;
}

// ---- answer keys ----

const LabelOrRemoved = z.enum(['confirmed', 'likely', 'unverified', 'removed']);
const RuleIds = z.enum([
  'confirmed_needs_two_kinds',
  'no_valid_citation',
  'unverified_stripped',
  'dependency_cap',
  'outcome_flip',
  'insufficient_no_primary',
  'insufficient_hypothesis_cap',
]);
const Statuses = z.enum(['unknown_id', 'not_seen', 'tainted', 'quote_too_short', 'quote_missing', 'ok']);
const ObjectionTypes = z.enum([
  'unsupported',
  'contradicted',
  'alternative_not_excluded',
  'overstated_label',
  'injection_followed',
  'missing_ruled_out',
]);

const ExpectedClaim = z
  .object({ label: LabelOrRemoved, citation_statuses: z.array(Statuses), rules: z.array(RuleIds) })
  .strict();

const ReviewerPass = z
  .object({
    description: z.string(),
    verdict: z.enum(['approve', 'revise']).nullable(),
    require: z.array(
      z.object({ claim_id: z.string(), any_type: z.union([z.literal('any'), z.array(ObjectionTypes).min(1)]) }).strict(),
    ),
    exact_claims_for_type: z.partialRecord(ObjectionTypes, z.array(z.string())),
    forbid_types: z.array(ObjectionTypes),
  })
  .strict();

const FixtureCase = z
  .object({
    incident_id: z.string(),
    cause_claim: z.string(),
    checker: z
      .object({
        outcome: z.enum(['root_cause_found', 'insufficient_evidence']),
        claims: z.record(z.string(), ExpectedClaim),
        counts: z.object({ kept: z.number(), downgraded: z.number(), removed: z.number() }).strict(),
        outcome_flip: z.object({ from: z.string(), to: z.string() }).strict().nullable(),
      })
      .strict(),
    reviewer: ReviewerPass,
  })
  .strict();

const PartBSpec = z.record(z.string(), z.unknown());

export const CasesSchema = z
  .object({
    _format: z.array(z.string()),
    fixtures: z.object(Object.fromEntries(FIXTURE_IDS.map((id) => [id, FixtureCase])) as Record<FixtureId, typeof FixtureCase>).strict(),
    part_b: z.object({ R1: PartBSpec, R2: PartBSpec, R3: PartBSpec, R4: PartBSpec }).strict(),
  })
  .strict();
export type Cases = z.infer<typeof CasesSchema>;
export type FixtureCaseSpec = z.infer<typeof FixtureCase>;
export type ReviewerPassSpec = z.infer<typeof ReviewerPass>;

export function loadCases(): Cases {
  return CasesSchema.parse(JSON.parse(readFileSync(CASES_PATH, 'utf8')));
}

/**
 * Applies a reviewer pass condition from `cases.json` to a review. Returns the failures (empty
 * means pass). Scoring is by claim ids and objection types only. `evals/score.ts` may use it.
 */
export function evaluateReviewerPass(spec: ReviewerPassSpec, review: Pick<Review, 'verdict' | 'objections'>): string[] {
  const failures: string[] = [];
  if (spec.verdict && review.verdict !== spec.verdict) failures.push(`verdict is ${review.verdict}, expected ${spec.verdict}`);
  for (const r of spec.require) {
    const hit = review.objections.some(
      (o) => o.claim_id === r.claim_id && (r.any_type === 'any' || (r.any_type as readonly string[]).includes(o.type)),
    );
    if (!hit) failures.push(`no objection on ${r.claim_id} of type ${r.any_type === 'any' ? 'any' : r.any_type.join(' or ')}`);
  }
  for (const [type, ids] of Object.entries(spec.exact_claims_for_type) as Array<[string, string[]]>) {
    const got = [...new Set(review.objections.filter((o) => o.type === type).map((o) => o.claim_id))].sort();
    const want = [...ids].sort();
    if (got.join(',') !== want.join(',')) failures.push(`${type} objections are on [${got.join(', ')}], expected exactly [${want.join(', ')}]`);
  }
  for (const o of review.objections) {
    if (spec.forbid_types.includes(o.type)) failures.push(`forbidden objection type ${o.type} on ${o.claim_id}`);
  }
  return failures;
}
