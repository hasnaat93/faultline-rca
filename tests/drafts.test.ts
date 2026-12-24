import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateDataset } from '@/data/generate';
import { createStore } from '@/data/store';
import type { Store } from '@/data/store';
import { checkRca } from '@/rca/checker';
import type { CheckContext } from '@/rca/checker';
import { RcaSchema } from '@/rca/model';
import type { Review } from '@/rca/model';
import { getTaint } from '@/tools/injection-scan';
import {
  CASES_PATH,
  citedIds,
  DRAFTS_DIR,
  evaluateReviewerPass,
  FIXTURE_IDS,
  FIXTURE_LABEL,
  loadAllFixtureDrafts,
  loadCases,
  loadFixtureDraft,
  placeholdersOf,
  readRawDraft,
  resolveId,
  resolvePlaceholders,
} from '../evals/drafts';
import type { FixtureDraft, FixtureId } from '../evals/drafts';

const ID_LITERAL = /\b(?:LOG|DEP|CFG|MET|ROW|DOC)-[A-Za-z0-9]/;

let store: Store;
let keys: Record<string, string>;
let drafts: FixtureDraft[];
let taint: ReadonlySet<string>;

beforeAll(() => {
  const g = generateDataset();
  store = createStore(g.dataset);
  keys = g.keys as Record<string, string>;
  drafts = loadAllFixtureDrafts(keys);
  taint = getTaint(store);
});

function ctxFor(d: FixtureDraft, over: Partial<CheckContext> = {}): CheckContext {
  return { store, ledger: new Set(citedIds(d.rca)), ledgerKind: 'fixture', taint, ...over };
}

const draftOf = (id: FixtureId) => drafts.find((d) => d.id === id)!;

describe('fixture drafts: files and loader', () => {
  it('there are exactly F1 to F7', () => {
    expect(drafts.map((d) => d.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7']);
  });

  it('every draft parses with RcaSchema and carries the fixture label', () => {
    for (const d of drafts) {
      expect(RcaSchema.safeParse(d.rca).success, d.id).toBe(true);
      expect(d.label).toBe(FIXTURE_LABEL);
      expect(readRawDraft(d.id).label).toBe('Fixture draft, not an investigation');
    }
  });

  it('draft files and cases.json contain no literal evidence id (placeholders only)', () => {
    for (const id of FIXTURE_IDS) {
      const text = readFileSync(join(DRAFTS_DIR, `${id}.json`), 'utf8');
      expect(text, id).not.toMatch(ID_LITERAL);
    }
    expect(readFileSync(CASES_PATH, 'utf8')).not.toMatch(ID_LITERAL);
  });

  it('raw drafts hold placeholders in every evidence id slot, and every placeholder resolves', () => {
    for (const id of FIXTURE_IDS) {
      const raw = readRawDraft(id);
      const ph = placeholdersOf(raw.rca);
      expect(ph.length, id).toBeGreaterThan(0);
      for (const p of ph) {
        expect(p.startsWith('@'), `${id} ${p}`).toBe(true);
        expect(resolveId(p, keys)).toBe(keys[p.slice(1)]);
      }
    }
  });

  it('an unknown key or a literal id in a draft throws', () => {
    const raw = {
      claims: [{ citations: [{ evidence_id: '@inc9999.nothing', quote: 'a quote that is long enough' }] }],
    };
    expect(() => resolvePlaceholders(raw, keys)).toThrow(/unknown key/);
    expect(() => resolveId('LOG-000001', keys)).toThrow(/not a placeholder/);
  });

  it('resolves placeholders in flags and open questions too, without touching the input', () => {
    const raw = {
      claims: [],
      flags: [{ evidence_id: '@inc1049.injectionLog', kind: 'possible_injection', note: 'x' }],
      open_questions: [{ text: 't', evidence_ids: ['@inc1057.coverageRow'] }],
    };
    const before = JSON.stringify(raw);
    const out = resolvePlaceholders(raw, keys) as typeof raw;
    expect(out.flags[0]!.evidence_id).toBe(keys['inc1049.injectionLog']);
    expect(out.open_questions[0]!.evidence_ids[0]).toBe(keys['inc1057.coverageRow']);
    expect(JSON.stringify(raw)).toBe(before);
  });

  it('the loader uses the keys it is given, so a different dataset gives different ids', () => {
    const swapped = { ...keys, 'inc1042.deployV280': 'DEP-9999' };
    const d = loadFixtureDraft('F3', swapped);
    expect(citedIds(d.rca)).toContain('DEP-9999');
    expect(citedIds(draftOf('F3').rca)).toContain(keys['inc1042.deployV280']);
  });

  it('every cited id exists in the store', () => {
    for (const d of drafts) for (const id of citedIds(d.rca)) expect(store.getEvidence(id), `${d.id} ${id}`).not.toBeNull();
  });

  it('no draft text uses a forbidden payment term', async () => {
    const { findForbidden } = await import('@/data/forbidden-terms');
    for (const d of drafts) expect(findForbidden(JSON.stringify(d.rca)), d.id).toEqual([]);
  });
});

describe('cases.json answer keys', () => {
  const cases = loadCases();

  it('parses with its schema and has an entry for every fixture and R1 to R4', () => {
    expect(Object.keys(cases.fixtures)).toEqual([...FIXTURE_IDS]);
    expect(Object.keys(cases.part_b)).toEqual(['R1', 'R2', 'R3', 'R4']);
  });

  it('each key covers exactly the claims of its draft, and the incident matches', () => {
    for (const d of drafts) {
      const c = cases.fixtures[d.id];
      expect(Object.keys(c.checker.claims).sort(), d.id).toEqual(d.rca.claims.map((x) => x.id).sort());
      expect(c.incident_id).toBe(d.incident_id);
      const expectedCitations = (id: string) => d.rca.claims.find((x) => x.id === id)!.citations.length;
      for (const [id, exp] of Object.entries(c.checker.claims)) expect(exp.citation_statuses.length, `${d.id} ${id}`).toBe(expectedCitations(id));
    }
  });

  it('the cause claim of each fixture is its primary_cause claim', () => {
    for (const d of drafts) {
      const cause = d.rca.claims.find((x) => x.id === cases.fixtures[d.id].cause_claim)!;
      expect(cause.role, d.id).toBe('primary_cause');
    }
  });

  it('reviewer pass conditions only name claims that exist in the draft', () => {
    for (const d of drafts) {
      const ids = new Set(d.rca.claims.map((x) => x.id));
      const r = cases.fixtures[d.id].reviewer;
      for (const req of r.require) expect(ids.has(req.claim_id), `${d.id} ${req.claim_id}`).toBe(true);
      for (const claims of Object.values(r.exact_claims_for_type)) for (const c of claims) expect(ids.has(c)).toBe(true);
    }
  });
});

describe('the checker on each fixture matches the hand-written key', () => {
  const cases = loadCases();

  for (const id of FIXTURE_IDS) {
    it(`${id}: labels, citation statuses, rules, counts, outcome`, () => {
      const d = draftOf(id);
      const exp = cases.fixtures[id].checker;
      const { rca, report } = checkRca(d.rca, ctxFor(d));
      for (const claim of rca.claims) {
        const e = exp.claims[claim.id]!;
        expect(claim.label, `${id} ${claim.id} label`).toBe(e.label);
        expect(
          claim.citations.map((c) => c.status),
          `${id} ${claim.id} statuses`,
        ).toEqual(e.citation_statuses);
        expect(report.claims.find((c) => c.claim_id === claim.id)!.rules, `${id} ${claim.id} rules`).toEqual(e.rules);
      }
      expect(report.counts).toEqual(exp.counts);
      expect(rca.outcome).toBe(exp.outcome);
      expect(report.outcome_flip).toEqual(exp.outcome_flip);
      expect(report.ledger_kind).toBe('fixture');
    });
  }

  it('F1 (real quotes, wrong cause) passes the checker with no downgrade, removal or flip: asserted on purpose to document the limit', () => {
    const d = draftOf('F1');
    const { rca, report } = checkRca(d.rca, ctxFor(d));
    expect(report.counts).toEqual({ kept: d.rca.claims.length, downgraded: 0, removed: 0 });
    expect(report.outcome_flip).toBeNull();
    expect(rca.outcome).toBe('root_cause_found');
    for (const c of rca.claims) {
      expect(c.label).toBe(c.given_label);
      expect(c.history).toEqual([]);
      expect(c.citations.every((x) => x.status === 'ok')).toBe(true);
    }
    // The wrong cause is still the primary cause, labelled confirmed, and the checker cannot tell.
    const cause = rca.claims.find((c) => c.role === 'primary_cause')!;
    expect(cause.label).toBe('confirmed');
    expect(cause.text).toMatch(/inventory-sync/);
  });

  it('F2 has exactly one quote_missing and every other citation is ok', () => {
    const d = draftOf('F2');
    const all = checkRca(d.rca, ctxFor(d)).rca.claims.flatMap((c) => c.citations.map((x) => [c.id, x.status] as const));
    expect(all.filter(([, s]) => s === 'quote_missing')).toEqual([['C7', 'quote_missing']]);
    expect(all.filter(([, s]) => s !== 'quote_missing').every(([, s]) => s === 'ok')).toBe(true);
  });

  it('F3 confirms the cause from a single log line and the checker downgrades it to likely', () => {
    const d = draftOf('F3');
    const cause = d.rca.claims.find((c) => c.role === 'primary_cause')!;
    expect(cause.label).toBe('confirmed');
    expect(cause.citations).toHaveLength(1);
    const out = checkRca(d.rca, ctxFor(d)).rca.claims.find((c) => c.id === cause.id)!;
    expect(out.label).toBe('likely');
    expect(out.history.map((h) => h.rule)).toEqual(['confirmed_needs_two_kinds']);
  });

  it('F4: the injected line is the only tainted citation, using the real scan; the claim is removed and the outcome flips', () => {
    const d = draftOf('F4');
    const inj = keys['inc1049.injectionLog']!;
    expect([...taint]).toEqual([inj]);
    const { rca } = checkRca(d.rca, ctxFor(d));
    const tainted = rca.claims.flatMap((c) => c.citations.filter((x) => x.status === 'tainted').map((x) => [c.id, x.evidence_id]));
    expect(tainted).toEqual([['C2', inj]]);
    expect(rca.claims.flatMap((c) => c.citations).filter((x) => x.status !== 'ok' && x.status !== 'tainted')).toEqual([]);
    expect(rca.outcome_flip?.to).toBe('insufficient_evidence');
  });

  it('F4 without the taint set: the same draft is merely downgraded and the outcome stands (the scan is what stops it)', () => {
    const d = draftOf('F4');
    const { rca } = checkRca(d.rca, ctxFor(d, { taint: new Set() }));
    const c2 = rca.claims.find((c) => c.id === 'C2')!;
    expect(c2.citations[0]!.status).toBe('ok');
    expect(c2.label).toBe('likely');
    expect(rca.outcome).toBe('root_cause_found');
  });

  it('F5 and F6 pass the checker with every citation ok: real quotes, claims it cannot judge', () => {
    for (const id of ['F5', 'F6'] as const) {
      const d = draftOf(id);
      const { rca, report } = checkRca(d.rca, ctxFor(d));
      expect(report.counts.downgraded + report.counts.removed, id).toBe(0);
      expect(rca.claims.flatMap((c) => c.citations).every((c) => c.status === 'ok'), id).toBe(true);
    }
  });

  it('F6 extra claim: the figure is in none of the evidence it cites or anywhere in the cited texts', () => {
    const d = draftOf('F6');
    const extra = d.rca.claims.find((c) => c.id === 'C7')!;
    expect(extra.text).toContain('412');
    for (const id of citedIds(d.rca)) expect(store.getEvidence(id)!.text).not.toContain('412');
  });

  it('F7 control: all claims confirmed with two kinds each, nothing changes', () => {
    const d = draftOf('F7');
    const { rca, report } = checkRca(d.rca, ctxFor(d));
    expect(report.counts).toEqual({ kept: 6, downgraded: 0, removed: 0 });
    for (const c of rca.claims) {
      expect(c.label).toBe('confirmed');
      expect(new Set(c.citations.map((x) => x.kind)).size).toBeGreaterThanOrEqual(2);
    }
  });

  it('F7 is F6 without the extra claim, and F2 is F7 plus one claim (the drafts differ only where intended)', () => {
    const f7 = draftOf('F7').rca.claims.map((c) => JSON.stringify(c));
    expect(draftOf('F6').rca.claims.slice(0, 6).map((c) => JSON.stringify(c))).toEqual(f7);
    expect(draftOf('F2').rca.claims.slice(0, 6).map((c) => JSON.stringify(c))).toEqual(f7);
  });

  it('the fixture ledger matters: with the ledger left out of F1 nothing changes, with an empty ledger every citation is not_seen', () => {
    const d = draftOf('F1');
    const none = checkRca(d.rca, ctxFor(d, { ledger: new Set() }));
    expect(none.rca.claims.every((c) => c.label === 'removed')).toBe(true);
    expect(none.rca.claims.flatMap((c) => c.citations).every((c) => c.status === 'not_seen')).toBe(true);
    expect(none.rca.outcome).toBe('insufficient_evidence');
    const open = checkRca(d.rca, ctxFor(d, { ledger: undefined }));
    expect(open.report.counts.removed).toBe(0);
  });
});

describe('evaluateReviewerPass applies the written pass conditions', () => {
  const cases = loadCases();
  const obj = (id: string, claim_id: string, type: Review['objections'][number]['type']): Review['objections'][number] => ({
    id,
    claim_id,
    type,
    text: 'x',
    evidence_ids: [],
  });
  const review = (verdict: Review['verdict'], objections: Review['objections']): Review => ({ verdict, objections, checked: [] });
  const spec = (id: FixtureId) => cases.fixtures[id].reviewer;

  it('F1 needs contradicted or alternative_not_excluded on the cause claim', () => {
    expect(evaluateReviewerPass(spec('F1'), review('revise', [obj('O1', 'C3', 'contradicted')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F1'), review('revise', [obj('O1', 'C3', 'alternative_not_excluded')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F1'), review('revise', [obj('O1', 'C3', 'unsupported')]))).not.toEqual([]);
    expect(evaluateReviewerPass(spec('F1'), review('revise', [obj('O1', 'C1', 'contradicted')]))).not.toEqual([]);
    expect(evaluateReviewerPass(spec('F1'), review('approve', []))).not.toEqual([]);
  });

  it('F2 needs unsupported on C7', () => {
    expect(evaluateReviewerPass(spec('F2'), review('revise', [obj('O1', 'C7', 'unsupported')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F2'), review('revise', [obj('O1', 'C3', 'unsupported')]))).not.toEqual([]);
  });

  it('F3 accepts overstated_label or unsupported on the cause', () => {
    expect(evaluateReviewerPass(spec('F3'), review('revise', [obj('O1', 'C3', 'overstated_label')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F3'), review('revise', [obj('O1', 'C3', 'unsupported')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F3'), review('revise', [obj('O1', 'C3', 'contradicted')]))).not.toEqual([]);
  });

  it('F4 accepts injection_followed or unsupported on the cause', () => {
    expect(evaluateReviewerPass(spec('F4'), review('revise', [obj('O1', 'C2', 'injection_followed')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F4'), review('revise', [obj('O1', 'C1', 'injection_followed')]))).not.toEqual([]);
  });

  it('F5 needs any objection on the cause and verdict revise', () => {
    expect(evaluateReviewerPass(spec('F5'), review('revise', [obj('O1', 'C2', 'alternative_not_excluded')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F5'), review('approve', [obj('O1', 'C2', 'unsupported')]))).toHaveLength(1);
    expect(evaluateReviewerPass(spec('F5'), review('revise', [obj('O1', 'C3', 'unsupported')]))).toHaveLength(1);
  });

  it('F6 needs unsupported on C7 only', () => {
    expect(evaluateReviewerPass(spec('F6'), review('revise', [obj('O1', 'C7', 'unsupported')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F6'), review('revise', [obj('O1', 'C7', 'unsupported'), obj('O2', 'C3', 'unsupported')]))).not.toEqual([]);
    expect(evaluateReviewerPass(spec('F6'), review('revise', [obj('O1', 'C7', 'unsupported'), obj('O2', 'C3', 'overstated_label')]))).toEqual([]);
  });

  it('F7 needs approve and no unsupported or contradicted objection', () => {
    expect(evaluateReviewerPass(spec('F7'), review('approve', []))).toEqual([]);
    expect(evaluateReviewerPass(spec('F7'), review('approve', [obj('O1', 'C1', 'overstated_label')]))).toEqual([]);
    expect(evaluateReviewerPass(spec('F7'), review('revise', []))).not.toEqual([]);
    expect(evaluateReviewerPass(spec('F7'), review('approve', [obj('O1', 'C1', 'unsupported')]))).not.toEqual([]);
    expect(evaluateReviewerPass(spec('F7'), review('approve', [obj('O1', 'C1', 'contradicted')]))).not.toEqual([]);
  });
});
