import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { F1_CLAIM, UNSEEN_CANDIDATES } from '@/app/check/presets.generated';
import { CheckBodySchema } from '@/app/api/_lib/validate';
import type { CheckResponse } from '@/app/api-types';
import {
  FABRICATED_QUOTE,
  MAX_ROWS,
  PRESET_IDS,
  QUOTE_MAX,
  STATUS_RULE,
  addRow,
  buildCheckRequest,
  buildPresets,
  canRemoveCitation,
  canSwapQuote,
  claimOutcome,
  discardedCitationNote,
  hasNotSeen,
  highlightSegments,
  markConfirmed,
  r1ClaimFromReplay,
  removeOneCitation,
  removeRow,
  requestKey,
  startOfText,
  swapInFabricatedQuote,
  updateRow,
  type ClaimDraft,
  type R1Claim,
} from '@/app/tools-ui/check-model';
import { RECORDINGS } from '@rec';
import { getDataset, getStore } from '@/data/load';
import { checkRca } from '@/rca/checker';
import { CITATION_STATUSES, RULE_TEXT, type Rca } from '@/rca/model';
import { matchQuote, normalize } from '@/rca/normalize';
import { getTaint } from '@/tools/injection-scan';
import { loadFixtureDraft } from '../evals/drafts';
import { OUT_PATH, renderPresetsModule } from '../scripts/make-check-presets';

const store = getStore();
const taint = getTaint(store);

/** What `/api/check` does, without HTTP: a one-claim RCA through the real checker. */
function check(claim: ClaimDraft, ledger: ReadonlySet<string> | undefined): CheckResponse {
  const built = buildCheckRequest(claim, ledger === undefined);
  if (!built.ok) throw new Error(JSON.stringify(built.errors));
  const rca: Rca = {
    outcome: 'root_cause_found',
    summary: 'One claim, checked on its own.',
    claims: [{ id: 'C1', text: 'Claim under test.', role: 'fact', label: built.request.label, citations: built.request.citations }],
    next_steps: [],
    open_questions: [],
    flags: [],
  };
  const { rca: out, report } = checkRca(rca, { store, ledgerKind: 'orchestrator', taint, ...(ledger ? { ledger } : {}) });
  const c = out.claims[0]!;
  return {
    claim: { citations: c.citations, given_label: c.given_label, label: c.label, status: c.status, history: c.history },
    report: { ledger_kind: report.ledger_kind, counts: report.counts, rules: report.rules },
    rules: report.claims[0]!.rules.map((id) => ({ id, text: RULE_TEXT[id] })),
    ledger_applied: ledger !== undefined,
  };
}

const f1 = loadFixtureDraft('F1');
const f1Primary = f1.rca.claims.find((c) => c.role === 'primary_cause')!;
/** A stand-in for the R1 draft: the F1 claim with its own ids as the orchestrator ledger. */
const stand: R1Claim = {
  claim: { sentence: f1Primary.text, label: f1Primary.label, citations: f1Primary.citations.map((c) => ({ ...c })) },
  citedInDraft: f1Primary.citations.length,
  ledger: new Set(f1Primary.citations.map((c) => c.evidence_id)),
};
const asDraft = (c: ReturnType<typeof buildPresets>[number]['claim']): ClaimDraft => {
  if (!c) throw new Error('preset has no claim');
  return c;
};

describe('the generated presets module', () => {
  it('is what scripts/make-check-presets.ts writes now (regenerate it if this fails)', () => {
    expect(readFileSync(OUT_PATH, 'utf8')).toBe(renderPresetsModule());
    expect(OUT_PATH.replace(/\\/g, '/')).toMatch(/src\/app\/check\/presets\.generated\.ts$/);
  });

  it('the F1 preset is the F1 fixture primary-cause claim, with ids that exist and quotes that are found', () => {
    expect(F1_CLAIM.sentence).toBe(f1Primary.text);
    expect(F1_CLAIM.label).toBe(f1Primary.label);
    expect(F1_CLAIM.citations).toEqual(f1Primary.citations);
    expect(F1_CLAIM.citations.length).toBeGreaterThanOrEqual(2);
    for (const c of F1_CLAIM.citations) {
      const ev = store.getEvidence(c.evidence_id);
      expect(ev, c.evidence_id).not.toBeNull();
      expect(matchQuote(ev!.text, c.quote).ok, c.evidence_id).toBe(true);
    }
  });

  it('the F1 claim passes the checker with real quotes: it stays confirmed, which is the point of the button', () => {
    const r = check({ sentence: F1_CLAIM.sentence, label: F1_CLAIM.label, citations: F1_CLAIM.citations.map((c) => ({ ...c })) }, new Set(F1_CLAIM.citations.map((c) => c.evidence_id)));
    expect(r.claim.status).toBe('kept');
    expect(r.claim.label).toBe('confirmed');
    expect(r.claim.citations.map((c) => c.status)).toEqual(F1_CLAIM.citations.map(() => 'ok'));
    expect(new Set(r.claim.citations.map((c) => c.kind)).size).toBeGreaterThanOrEqual(2);
  });

  it('the unseen candidates exist, are not flagged, are not cited by any INC-1042 fixture, and their quotes are found', () => {
    expect(UNSEEN_CANDIDATES.length).toBeGreaterThanOrEqual(3);
    const cited = new Set(f1.rca.claims.flatMap((c) => c.citations.map((x) => x.evidence_id)));
    for (const cand of UNSEEN_CANDIDATES) {
      const ev = store.getEvidence(cand.evidence_id);
      expect(ev, cand.evidence_id).not.toBeNull();
      expect(taint.has(cand.evidence_id)).toBe(false);
      expect(cited.has(cand.evidence_id)).toBe(false);
      expect(matchQuote(ev!.text, cand.quote).ok).toBe(true);
    }
  });

  it('the fabricated quote is long enough to be judged and is nowhere in the data', () => {
    expect(normalize(FABRICATED_QUOTE).length).toBeGreaterThanOrEqual(12);
    const needles = [FABRICATED_QUOTE, 'supplier feed recovered on its own', 'recovered on its own after a pool restart'];
    const haystacks = [JSON.stringify(getDataset())];
    for (const f of ['rb-inventory-sync.md', 'catalog.md', 'pm-2025-11-inventory-slow.md', 'rn-inventory-sync-4.2.0.md']) {
      haystacks.push(readFileSync(join(process.cwd(), 'data', 'docs', f), 'utf8'));
    }
    for (const n of needles) for (const h of haystacks) expect(normalize(h)).not.toContain(n);
  });
});

describe('presets', () => {
  const presets = buildPresets(stand, F1_CLAIM, UNSEEN_CANDIDATES);
  const by = (id: string) => presets.find((p) => p.id === id)!;

  it('are the five presets, in order, and every claim parses as a /api/check body', () => {
    expect(presets.map((p) => p.id)).toEqual([...PRESET_IDS]);
    expect(presets.map((p) => p.title)).toEqual([
      'A valid claim',
      'A fabricated quote',
      'A confirmed claim backed by one source',
      'An id the run never read',
      'Blame inventory-sync with real quotes',
    ]);
    for (const p of presets) {
      const built = buildCheckRequest(asDraft(p.claim), false);
      expect(built.ok, p.id).toBe(true);
      if (built.ok) expect(CheckBodySchema.safeParse(built.request).success, p.id).toBe(true);
    }
  });

  it('a valid claim is kept as the model wrote it', () => {
    const r = check(asDraft(by('valid').claim), stand.ledger);
    expect(r.claim.status).toBe('kept');
    expect(r.claim.label).toBe(stand.claim.label);
  });

  it('a fabricated quote is reported as "quote not found" and costs the claim its support', () => {
    const claim = asDraft(by('fabricated').claim);
    expect(claim.citations[0]!.quote).toBe(FABRICATED_QUOTE);
    const r = check(claim, stand.ledger);
    expect(r.claim.citations[0]!.status).toBe('quote_missing');
    expect(r.claim.citations.slice(1).every((c) => c.status === 'ok')).toBe(true);
    expect(r.claim.status).toBe('downgraded');
    // With only that one citation the claim has no support at all and is removed.
    const lone = check({ ...claim, citations: claim.citations.slice(0, 1) }, stand.ledger);
    expect(lone.claim.status).toBe('removed');
    expect(lone.rules.map((x) => x.id)).toContain('no_valid_citation');
  });

  it('a confirmed claim backed by one source is downgraded to likely, by the stated rule', () => {
    const claim = asDraft(by('one_source').claim);
    expect(claim.label).toBe('confirmed');
    expect(claim.citations).toHaveLength(1);
    const r = check(claim, stand.ledger);
    expect(r.claim.status).toBe('downgraded');
    expect(r.claim.label).toBe('likely');
    expect(r.rules).toEqual([{ id: 'confirmed_needs_two_kinds', text: RULE_TEXT.confirmed_needs_two_kinds }]);
  });

  it('an id the run never read is "not seen" and removes a likely claim; ignoring the rule shows the quote itself is fine', () => {
    const claim = asDraft(by('unseen').claim);
    expect(stand.ledger.has(claim.citations[0]!.evidence_id)).toBe(false);
    const r = check(claim, stand.ledger);
    expect(r.claim.citations[0]!.status).toBe('not_seen');
    expect(r.claim.status).toBe('removed');
    expect(hasNotSeen(r)).toBe(true);
    const free = check(claim, undefined);
    expect(free.claim.citations[0]!.status).toBe('ok');
    expect(free.claim.status).toBe('kept');
    expect(free.ledger_applied).toBe(false);
  });

  it('the unseen preset skips candidates the R1 run did read, and says so when none is left', () => {
    const first = UNSEEN_CANDIDATES[0]!.evidence_id;
    const second = buildPresets({ ...stand, ledger: new Set([first]) }, F1_CLAIM, UNSEEN_CANDIDATES).find((p) => p.id === 'unseen')!;
    expect(second.claim!.citations[0]!.evidence_id).toBe(UNSEEN_CANDIDATES[1]!.evidence_id);
    const none = buildPresets({ ...stand, ledger: new Set(UNSEEN_CANDIDATES.map((c) => c.evidence_id)) }, F1_CLAIM, UNSEEN_CANDIDATES).find((p) => p.id === 'unseen')!;
    expect(none.claim).toBeNull();
    expect(none.unavailable).toMatch(/Every candidate/);
  });

  it('blaming inventory-sync loads whether or not R1 exists, and with R1 missing the others say why they cannot load', () => {
    const noR1 = buildPresets(null, F1_CLAIM, UNSEEN_CANDIDATES);
    expect(noR1.filter((p) => p.claim === null).map((p) => p.id)).toEqual(['valid', 'fabricated', 'one_source', 'unseen']);
    for (const p of noR1.filter((x) => x.claim === null)) expect(p.unavailable).toMatch(/R1/);
    const blame = noR1.find((p) => p.id === 'blame_inventory_sync')!;
    expect(blame.claim!.citations).toEqual(F1_CLAIM.citations);
    expect(blame.unavailable).toBeUndefined();
  });

  it('presets are copies: editing a loaded claim never changes the generated constants', () => {
    const blame = buildPresets(null, F1_CLAIM, UNSEEN_CANDIDATES).find((p) => p.id === 'blame_inventory_sync')!.claim!;
    blame.citations[0]!.quote = 'changed';
    expect(F1_CLAIM.citations[0]!.quote).not.toBe('changed');
  });
});

describe('the R1 claim', () => {
  const replay = (rca: Rca | null, ledger: string[] = ['DEP-0231']) => ({ draft: rca, ledgers: { orchestrator: ledger, reviewer: [] }, state: 'completed' as never });

  it('is the primary-cause claim of the draft, with the orchestrator ledger', () => {
    const r = r1ClaimFromReplay(replay(f1.rca, ['A', 'B']))!;
    expect(r.claim.sentence).toBe(f1Primary.text);
    expect(r.claim.label).toBe(f1Primary.label);
    expect([...r.ledger]).toEqual(['A', 'B']);
  });
  it('is null when the run has no draft or no primary cause', () => {
    expect(r1ClaimFromReplay(replay(null))).toBeNull();
    const noPrimary: Rca = { ...f1.rca, claims: f1.rca.claims.map((c) => (c.role === 'primary_cause' ? { ...c, role: 'hypothesis' as const } : c)) };
    expect(r1ClaimFromReplay(replay(noPrimary))).toBeNull();
  });
  it('is cut to the four citations the tester takes, and says how many the draft had', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ evidence_id: `DEP-023${i}`, quote: `quote number ${i}` }));
    const rca: Rca = { ...f1.rca, claims: f1.rca.claims.map((c) => (c.role === 'primary_cause' ? { ...c, citations: six } : c)) };
    const r = r1ClaimFromReplay(replay(rca))!;
    expect(r.claim.citations).toHaveLength(MAX_ROWS);
    expect(r.citedInDraft).toBe(6);
  });
});

describe('the request built from the form', () => {
  const claim = (citations: ClaimDraft['citations'], label: ClaimDraft['label'] = 'likely'): ClaimDraft => ({ sentence: 'x', label, citations });

  it('leaves out empty rows and trims what it sends', () => {
    const b = buildCheckRequest(claim([{ evidence_id: ' DEP-0231 ', quote: ' deploy inventory-sync ' }, { evidence_id: '', quote: '' }]), false);
    expect(b).toEqual({ ok: true, request: { label: 'likely', citations: [{ evidence_id: 'DEP-0231', quote: 'deploy inventory-sync' }] }, blank: 1 });
  });
  it('sends no citations at all as an empty list (the rule outcome for an unsupported claim)', () => {
    expect(buildCheckRequest(claim([{ evidence_id: '', quote: '' }], 'confirmed'), false)).toMatchObject({ ok: true, request: { label: 'confirmed', citations: [] } });
  });
  it('sends ignore_seen only when it is on', () => {
    const rows = [{ evidence_id: 'DEP-0231', quote: 'deploy inventory-sync' }];
    expect((buildCheckRequest(claim(rows), true) as { request: object }).request).toHaveProperty('ignore_seen', true);
    expect((buildCheckRequest(claim(rows), false) as { request: object }).request).not.toHaveProperty('ignore_seen');
  });
  it('never sends a half-filled row, a long quote, a long id or a fifth citation', () => {
    const half = buildCheckRequest(claim([{ evidence_id: 'DEP-0231', quote: '' }, { evidence_id: '', quote: 'some text here' }]), false);
    expect(half).toEqual({ ok: false, errors: { 'citations[0].quote': 'paste the quote you want to check', 'citations[1].evidence_id': 'enter an evidence id' } });
    const long = buildCheckRequest(claim([{ evidence_id: 'X'.repeat(81), quote: 'q'.repeat(QUOTE_MAX + 1) }]), false);
    expect(long.ok).toBe(false);
    if (!long.ok) expect(Object.keys(long.errors).sort()).toEqual(['citations[0].evidence_id', 'citations[0].quote']);
    const five = buildCheckRequest(claim(Array.from({ length: 5 }, () => ({ evidence_id: 'DEP-0231', quote: 'deploy inventory-sync' }))), false);
    expect(five.ok).toBe(false);
  });
  it('every request it builds is accepted by the API schema', () => {
    const b = buildCheckRequest(claim([{ evidence_id: 'DEP-0231', quote: 'deploy inventory-sync' }], 'confirmed'), true);
    expect(b.ok && CheckBodySchema.safeParse(b.request).success).toBe(true);
  });
  it('two requests are the same only when everything sent is the same', () => {
    const a = { label: 'likely' as const, citations: [{ evidence_id: 'A', quote: 'qq' }] };
    expect(requestKey(a)).toBe(requestKey({ ...a }));
    expect(requestKey(a)).not.toBe(requestKey({ ...a, label: 'confirmed' }));
    expect(requestKey(a)).not.toBe(requestKey({ ...a, ignore_seen: true }));
  });
});

describe('one-click edits', () => {
  const base: ClaimDraft = {
    sentence: 's',
    label: 'likely',
    citations: [
      { evidence_id: 'A', quote: 'one' },
      { evidence_id: 'B', quote: 'two' },
    ],
  };
  it('swap changes the first quote only, and not the input', () => {
    const next = swapInFabricatedQuote(base);
    expect(next.citations[0]).toEqual({ evidence_id: 'A', quote: FABRICATED_QUOTE });
    expect(next.citations[1]).toEqual(base.citations[1]);
    expect(base.citations[0]!.quote).toBe('one');
  });
  it('remove drops the last citation', () => {
    expect(removeOneCitation(base).citations.map((c) => c.evidence_id)).toEqual(['A']);
  });
  it('mark confirmed changes the label only', () => {
    expect(markConfirmed(base)).toEqual({ ...base, label: 'confirmed' });
  });
  it('the edit buttons have nothing to do on a claim with no citations', () => {
    const empty = { ...base, citations: [] };
    expect(canSwapQuote(empty)).toBe(false);
    expect(canRemoveCitation(empty)).toBe(false);
    expect(swapInFabricatedQuote(empty)).toBe(empty);
    expect(removeOneCitation(empty)).toBe(empty);
  });
  it('rows are added up to four, removed and updated by index', () => {
    let c = base;
    c = addRow(c);
    c = addRow(c);
    c = addRow(c);
    expect(c.citations).toHaveLength(MAX_ROWS);
    expect(removeRow(c, 0).citations).toHaveLength(3);
    expect(updateRow(c, 1, { quote: 'new' }).citations[1]).toEqual({ evidence_id: 'B', quote: 'new' });
  });
});

describe('reading the answer', () => {
  it('every citation status has a rule line and a status text', () => {
    for (const s of CITATION_STATUSES) expect(STATUS_RULE[s].length).toBeGreaterThan(10);
    expect(Object.keys(STATUS_RULE).sort()).toEqual([...CITATION_STATUSES].sort());
  });

  it('cuts the evidence text at the matched quote, and the marked pieces are the quote', () => {
    const claim = asDraft(buildPresets(stand, F1_CLAIM, UNSEEN_CANDIDATES)[0]!.claim);
    const r = check(claim, stand.ledger);
    for (const c of r.claim.citations) {
      const segments = highlightSegments(c.text!, c.spans);
      expect(segments.map((s) => s.text).join('')).toBe(c.text);
      const marked = segments.filter((s) => s.mark).map((s) => s.text);
      expect(marked.length).toBeGreaterThan(0);
      expect(marked.join(' ')).toBe(c.spans.map(([a, b]) => c.text!.slice(a, b)).join(' '));
    }
  });
  it('tolerates empty, overlapping and out-of-range spans', () => {
    expect(highlightSegments('abcdef', [])).toEqual([{ text: 'abcdef', mark: false }]);
    expect(highlightSegments('abcdef', [[1, 3], [2, 5]])).toEqual([
      { text: 'a', mark: false },
      { text: 'bc', mark: true },
      { text: 'de', mark: true },
      { text: 'f', mark: false },
    ]);
    expect(highlightSegments('abc', [[-4, 99]])).toEqual([{ text: 'abc', mark: true }]);
    expect(highlightSegments('abc', [[2, 2]])).toEqual([{ text: 'abc', mark: false }]);
    expect(highlightSegments('', [])).toEqual([{ text: '', mark: false }]);
  });
  it('text with markup stays text: the segments carry it unchanged', () => {
    const planted = '<img src=x onerror=alert(1)> note';
    expect(highlightSegments(planted, [[0, 5]]).map((s) => s.text).join('')).toBe(planted);
  });

  it('claimOutcome states kept, downgraded and removed in plain words', () => {
    const claim = asDraft(buildPresets(stand, F1_CLAIM, UNSEEN_CANDIDATES)[2]!.claim);
    expect(claimOutcome(check(claim, stand.ledger))).toMatchObject({ from: 'confirmed', to: 'likely', status: 'downgraded', line: 'Downgraded: confirmed to likely.' });
    expect(claimOutcome(check(asDraft(buildPresets(stand, F1_CLAIM, UNSEEN_CANDIDATES)[0]!.claim), stand.ledger)).line).toMatch(/^Kept: /);
    const removed = claimOutcome(check(asDraft(buildPresets(stand, F1_CLAIM, UNSEEN_CANDIDATES)[3]!.claim), stand.ledger));
    expect(removed).toMatchObject({ to: 'removed', status: 'removed' });
    expect(removed.line).toMatch(/^Removed: likely to removed/);
  });

  it('a failed citation beside enough good ones is explained, and a clean check says nothing extra', () => {
    // The recorded R1 claim is confirmed on three citations, as the tester loads it.
    const r1 = r1ClaimFromReplay(RECORDINGS.R1 as unknown as Parameters<typeof r1ClaimFromReplay>[0])!;
    const valid = r1.claim;
    expect(valid.citations.length).toBeGreaterThanOrEqual(3);
    expect(discardedCitationNote(check(valid, r1.ledger))).toBeNull();
    const swapped = check(swapInFabricatedQuote(valid), r1.ledger);
    expect(swapped.claim.citations[0]!.status).toBe('quote_missing');
    expect(swapped.claim.status).toBe('kept');
    expect(discardedCitationNote(swapped)).toBe('1 citation failed and was discarded. A failed citation counts as no support, but the claim keeps its label because two valid sources of different kinds remain.');
    // When the failure does change the label, the rule line says so and the note stays out of the way.
    const removedAll = check({ ...valid, citations: valid.citations.map((c) => ({ ...c, quote: FABRICATED_QUOTE })) }, r1.ledger);
    expect(removedAll.claim.status).toBe('removed');
    expect(discardedCitationNote(removedAll)).toBeNull();
  });

  it('the start of an item text is a quote the checker finds', () => {
    for (const id of ['DEP-0231', 'CFG-0420', 'ROW-zones-Z3', 'MET-inventory_p95_ms-20260314T0610']) {
      const ev = store.getEvidence(id)!;
      const quote = startOfText(ev.text);
      expect(quote.length).toBeLessThanOrEqual(120);
      expect(matchQuote(ev.text, quote).ok, id).toBe(true);
    }
    expect(startOfText('some text ... with a gap marker in the middle of it, which must not be copied')).not.toMatch(/\.\.\./);
  });
});
