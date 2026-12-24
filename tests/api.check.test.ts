import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckResponse } from '@/app/api-types';
import { resetLimitersForTests } from '@/app/api/_lib/rate-limit';
import { getStore } from '@/data/load';
import { normalize } from '@/rca/normalize';
import { CITATION_STATUS_TEXT, RULE_TEXT } from '@/rca/model';
import { getTaint } from '@/tools/injection-scan';

/**
 * AC16, API half: the claim tester runs the real checker against the real store. Only the R1
 * recording is replaced, by a minimal one whose orchestrator ledger holds ids this test picks.
 */
const state = vi.hoisted(() => ({ ledger: [] as string[], explode: false }));
vi.mock('@rec', () => ({
  RECORDINGS: {
    R1: {
      ledgers: {
        get orchestrator(): string[] {
          if (state.explode) throw new Error('boom at D:\\secret\\file.ts:1:1');
          return state.ledger;
        },
        reviewer: [],
      },
    },
  },
}));

import * as check from '@/app/api/check/route';

const DEP = 'DEP-0231'; // deploy, seen
const CFG = 'CFG-0420'; // config, seen
const UNSEEN = 'DEP-0232'; // deploy, real but not in the ledger
let tainted = '';

const store = getStore();
function quoteOf(id: string, n = 40): string {
  const ev = store.getEvidence(id);
  if (!ev) throw new Error(`test setup: no evidence ${id}`);
  return normalize(ev.text).slice(0, n);
}
const cite = (id: string, quote = quoteOf(id)) => ({ evidence_id: id, quote });

let ipSeq = 0;
async function run(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: CheckResponse & { error?: { code: string; message: string } }; text: string }> {
  const res = await check.POST(
    new Request('http://localhost/api/check', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'x-forwarded-for': `192.0.2.${(ipSeq++ % 250) + 1}`, ...headers },
    }),
  );
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text), text };
}

beforeAll(() => {
  const t = [...getTaint(store)];
  expect(t.length).toBeGreaterThan(0);
  tainted = t[0]!;
});
beforeEach(() => {
  resetLimitersForTests();
  state.explode = false;
  state.ledger = [DEP, CFG, tainted];
});

describe('POST /api/check', () => {
  it('keeps a confirmed claim with two valid citations of two kinds', async () => {
    const r = await run({ label: 'confirmed', citations: [cite(DEP), cite(CFG)] });
    expect(r.status).toBe(200);
    expect(r.json.claim.given_label).toBe('confirmed');
    expect(r.json.claim.label).toBe('confirmed');
    expect(r.json.claim.status).toBe('kept');
    expect(r.json.claim.citations.map((c) => c.status)).toEqual(['ok', 'ok']);
    expect(r.json.claim.citations.map((c) => c.kind)).toEqual(['deploy', 'config']);
    expect(r.json.rules).toEqual([]);
    expect(r.json.report).toEqual({ ledger_kind: 'orchestrator', counts: { kept: 1, downgraded: 0, removed: 0 }, rules: {} });
    expect(r.json.ledger_applied).toBe(true);
  });

  it('downgrades confirmed to likely with one valid citation and quotes the rule', async () => {
    const r = await run({ label: 'confirmed', citations: [cite(DEP)] });
    expect(r.json.claim.label).toBe('likely');
    expect(r.json.claim.status).toBe('downgraded');
    expect(r.json.rules).toEqual([{ id: 'confirmed_needs_two_kinds', text: RULE_TEXT.confirmed_needs_two_kinds }]);
    expect(r.json.report.rules).toEqual({ confirmed_needs_two_kinds: 1 });
    expect(r.json.report.counts).toEqual({ kept: 0, downgraded: 1, removed: 0 });
    const last = r.json.claim.history.at(-1)!;
    expect(last).toMatchObject({ actor: 'checker', from: 'confirmed', to: 'likely', rule: 'confirmed_needs_two_kinds' });
  });

  it('a fabricated quote is "quote not found" and the claim is removed', async () => {
    const r = await run({ label: 'likely', citations: [cite(DEP, 'the supplier feed was rewritten by a rogue cron job')] });
    expect(r.status).toBe(200);
    const c = r.json.claim.citations[0]!;
    expect(c.status).toBe('quote_missing');
    expect(CITATION_STATUS_TEXT[c.status]).toBe('quote not found');
    expect(c.spans).toEqual([]);
    expect(r.json.claim.label).toBe('removed');
    expect(r.json.claim.status).toBe('removed');
    expect(r.json.rules.map((x) => x.id)).toEqual(['no_valid_citation']);
    expect(r.json.rules[0]!.text).toBe(RULE_TEXT.no_valid_citation);
    expect(r.json.report.counts).toEqual({ kept: 0, downgraded: 0, removed: 1 });
  });

  it('a real quote is found and reported with its matched span', async () => {
    const r = await run({ label: 'likely', citations: [cite(DEP, 'batch size raised to 500 items')] });
    const c = r.json.claim.citations[0]!;
    expect(c.status).toBe('ok');
    expect(CITATION_STATUS_TEXT[c.status]).toBe('quote found');
    expect(c.spans.length).toBe(1);
    const [from, to] = c.spans[0]!;
    expect(c.text!.slice(from, to)).toBe('batch size raised to 500 items');
    expect(r.json.claim.label).toBe('likely');
  });

  it('reports an id that does not exist', async () => {
    const r = await run({ label: 'likely', citations: [cite('LOG-999999', 'some quote that is long enough')] });
    expect(r.json.claim.citations[0]!.status).toBe('unknown_id');
    expect(r.json.claim.label).toBe('removed');
  });

  it('keeps an unverified claim and strips nothing from view, noting the invalid citation', async () => {
    const r = await run({ label: 'unverified', citations: [cite(DEP, 'nothing like the real text at all')] });
    expect(r.json.claim.label).toBe('unverified');
    expect(r.json.claim.status).toBe('kept');
    expect(r.json.claim.citations[0]!.status).toBe('quote_missing');
    expect(r.json.rules.map((x) => x.id)).toEqual(['unverified_stripped']);
  });

  it('takes no citations at all: likely is removed, unverified stays', async () => {
    expect((await run({ label: 'likely', citations: [] })).json.claim.label).toBe('removed');
    const u = await run({ label: 'unverified', citations: [] });
    expect(u.json.claim.label).toBe('unverified');
    expect(u.json.rules).toEqual([]);
  });

  it('applies the seen-in-run rule, and ignore_seen skips only that rule', async () => {
    const body = { label: 'likely', citations: [cite(UNSEEN)] };
    const withRule = await run(body);
    expect(withRule.json.claim.citations[0]!.status).toBe('not_seen');
    expect(CITATION_STATUS_TEXT.not_seen).toContain('not seen');
    expect(withRule.json.claim.label).toBe('removed');
    expect(withRule.json.ledger_applied).toBe(true);

    const without = await run({ ...body, ignore_seen: true });
    expect(without.json.claim.citations[0]!.status).toBe('ok');
    expect(without.json.claim.label).toBe('likely');
    expect(without.json.ledger_applied).toBe(false);

    // ignore_seen false is the same as absent.
    expect((await run({ ...body, ignore_seen: false })).json.claim.label).toBe('removed');
    // It does not switch off the other rules: a fabricated quote still fails.
    const fake = await run({ label: 'likely', ignore_seen: true, citations: [cite(UNSEEN, 'a quote that is not in this deploy')] });
    expect(fake.json.claim.label).toBe('removed');
  });

  it('the ledger is the recorded one: an id added to it server-side is seen', async () => {
    state.ledger = [...state.ledger, UNSEEN];
    const r = await run({ label: 'likely', citations: [cite(UNSEEN)] });
    expect(r.json.claim.citations[0]!.status).toBe('ok');
  });

  it('the client cannot supply a ledger', async () => {
    for (const body of [
      { label: 'likely', citations: [cite(UNSEEN)], ledger: [UNSEEN] },
      { label: 'likely', citations: [cite(UNSEEN)], seen: [UNSEEN] },
      { label: 'likely', citations: [{ ...cite(UNSEEN), seen: true }] },
      { label: 'likely', citations: [cite(UNSEEN)], ignore_seen: 'yes' },
    ]) {
      const r = await run(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error!.code).toBe('bad_request');
    }
    const named = await run({ label: 'likely', citations: [cite(UNSEEN)], ledger: [UNSEEN] });
    expect(named.json.error!.message).toMatch(/unknown property/);
  });

  it('counts injection-flagged evidence as zero support', async () => {
    const r = await run({ label: 'likely', citations: [cite(tainted, quoteOf(tainted, 60))] });
    expect(r.json.claim.citations[0]!.status).toBe('tainted');
    expect(r.json.claim.label).toBe('removed');
  });

  it('rejects bad input with 400', async () => {
    const good = cite(DEP);
    for (const body of [
      { label: 'certain', citations: [] },
      { citations: [] },
      { label: 'likely' },
      { label: 'likely', citations: [good, good, good, good, good] },
      { label: 'likely', citations: [{ evidence_id: DEP }] },
      { label: 'likely', citations: [{ evidence_id: DEP, quote: '' }] },
      { label: 'likely', citations: [{ evidence_id: DEP, quote: 'x'.repeat(501) }] },
      { label: 'likely', citations: 'DEP-0231' },
      [],
      null,
      'text',
    ]) {
      const r = await run(JSON.stringify(body));
      expect(r.status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    expect((await run('')).status).toBe(400);
    expect((await run('{nope')).status).toBe(400);
  });

  it('accepts exactly four citations', async () => {
    const r = await run({ label: 'confirmed', citations: [cite(DEP), cite(CFG), cite(DEP, 'deploy inventory-sync v4.2.0'), cite(CFG, 'solver_timeout_ms')] });
    expect(r.status).toBe(200);
    expect(r.json.claim.citations).toHaveLength(4);
    expect(r.json.claim.label).toBe('confirmed');
  });

  it('never says the claim is true, only that a quote was or was not found', async () => {
    const results = [
      await run({ label: 'confirmed', citations: [cite(DEP), cite(CFG)] }),
      await run({ label: 'confirmed', citations: [cite(DEP)] }),
      await run({ label: 'likely', citations: [cite(DEP, 'a made up sentence for this test')] }),
    ];
    for (const r of results) {
      const words = [
        ...r.json.claim.history.map((h) => h.reason),
        ...r.json.rules.map((x) => x.text),
        ...Object.values(CITATION_STATUS_TEXT),
      ].join(' ');
      expect(words).not.toMatch(/\b(claim|cause|conclusion)\b[^.]{0,20}\b(is|are|was)\b[^.]{0,10}\b(true|correct|proven|right)\b/i);
      expect(words).not.toMatch(/claim true|proves the claim/i);
    }
  });

  it('answers 503 "recording unavailable" when there is no R1 recording', async () => {
    vi.resetModules();
    vi.doMock('@rec', () => ({ RECORDINGS: {} }));
    const fresh = await import('@/app/api/check/route');
    const res = await fresh.POST(new Request('http://localhost/api/check', { method: 'POST', body: JSON.stringify({ label: 'likely', citations: [] }) }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'recording unavailable' } });
    vi.doUnmock('@rec');
    vi.resetModules();
  });

  it('a failure inside the check is a generic 500', async () => {
    state.explode = true;
    const r = await run({ label: 'likely', citations: [cite(DEP)] });
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: { code: 'internal', message: 'Internal error' } });
    expect(r.text).not.toMatch(/boom|secret|\.ts/);
  });

  it('is limited to 30 checks a minute per address', async () => {
    const ip = { 'x-forwarded-for': '203.0.113.99' };
    for (let i = 0; i < 30; i++) expect((await run({ label: 'unverified', citations: [] }, ip)).status).toBe(200);
    const limited = await check.POST(
      new Request('http://localhost/api/check', { method: 'POST', body: '{}', headers: ip }),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).not.toBeNull();
  });

  it('is never cached', async () => {
    const res = await check.POST(new Request('http://localhost/api/check', { method: 'POST', body: JSON.stringify({ label: 'unverified', citations: [] }) }));
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
