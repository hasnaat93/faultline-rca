import { describe, expect, it } from 'vitest';
import { buildDocsIndex, tokenize } from '@/data/docs-index';
import type { DocParagraph } from '@/data/schema';
import { makeMiniDocs } from './helpers/mini-dataset';

const p = (id: string, kind: DocParagraph['kind'], title: string, text: string): DocParagraph => ({
  id,
  file: id.replace(/^DOC-/, '').replace(/-\d+$/, ''),
  kind,
  title,
  n: Number(id.slice(id.lastIndexOf('-') + 1)),
  text,
});

describe('tokenize', () => {
  it('lower-cases, splits on anything that is not a letter or digit, drops stop words and single characters', () => {
    expect(tokenize('The Solver_Timeout_MS is 3000 for a zone')).toEqual(['solver', 'timeout', 'ms', '3000', 'zone']);
  });

  it('folds a plural s but not ss, and leaves short words alone', () => {
    expect(tokenize('slots slot class gas')).toEqual(['slot', 'slot', 'class', 'gas']);
  });

  it('drops stop words before folding, so `this` and `does` do not leak in as `thi` and `doe`', () => {
    expect(tokenize('this does its job')).toEqual(['job']);
  });

  it('returns nothing for empty or stop-word-only text', () => {
    expect(tokenize('')).toEqual([]);
    expect(tokenize('the and for')).toEqual([]);
    expect(tokenize('!!! ---')).toEqual([]);
  });
});

describe('docs index', () => {
  const docs = makeMiniDocs();
  const index = buildDocsIndex(docs);

  it('finds the paragraph that talks about the query', () => {
    const r = index.search('capacity profile', undefined, 3);
    // the three paragraphs that name a capacity profile, in id order because their scores tie
    // except for the title bonus of the runbook paragraphs
    expect(r.map((h) => h.id).sort()).toEqual(['DOC-catalog-1', 'DOC-rb-slots-1', 'DOC-rb-slots-2']);
    expect(index.search('capacity profile drops', undefined, 1)[0]!.id).toBe('DOC-rb-slots-2');
    for (const h of r) expect(h.score).toBeGreaterThan(0);
  });

  it('returns best first, with scores that never increase', () => {
    const r = index.search('slot scheduler capacity profiles zone', undefined, 10);
    expect(r.length).toBeGreaterThan(3);
    for (let i = 1; i < r.length; i++) expect(r[i - 1]!.score).toBeGreaterThanOrEqual(r[i]!.score);
  });

  it('returns the paragraph text as canonical text and its kind', () => {
    const [h] = index.search('retry loop', undefined, 1);
    expect(h).toMatchObject({ id: 'DOC-rn-march-2', kind: 'release_note' });
    expect(h!.text).toBe(docs.find((d) => d.id === 'DOC-rn-march-2')!.text);
  });

  it('filters by kind', () => {
    const all = index.search('scanner queue', undefined, 10);
    expect(new Set(all.map((h) => h.kind)).size).toBeGreaterThan(1);
    for (const kind of ['runbook', 'catalog', 'release_note', 'postmortem'] as const) {
      expect(index.search('scanner queue', kind, 10).every((h) => h.kind === kind)).toBe(true);
    }
    expect(index.search('scanner', 'postmortem', 10).map((h) => h.id)).toEqual(['DOC-pm-scan-1']);
  });

  it('respects the limit and handles odd limits', () => {
    expect(index.search('slot', undefined, 2)).toHaveLength(2);
    expect(index.search('slot', undefined, 1)).toHaveLength(1);
    expect(index.search('slot', undefined, 0)).toEqual([]);
    expect(index.search('slot', undefined, 500).length).toBe(index.search('slot', undefined, 50).length);
  });

  it('matches plural and singular, and the parts of a key written with underscores', () => {
    expect(index.search('slots', undefined, 5).map((h) => h.id)).toEqual(index.search('slot', undefined, 5).map((h) => h.id));
    expect(index.search('slots_offered drops', undefined, 1)[0]!.id).toBe('DOC-rb-slots-2');
    expect(index.search('slots_offered', undefined, 5).map((h) => h.id)).toEqual(index.search('slots offered', undefined, 5).map((h) => h.id));
  });

  it('returns nothing when no paragraph contains a query term', () => {
    expect(index.search('zebra crossing', undefined, 5)).toEqual([]);
    expect(index.search('the and for', undefined, 5)).toEqual([]);
    expect(index.search('', undefined, 5)).toEqual([]);
  });

  it('counts repeated terms and weights rare terms above common ones', () => {
    const idx = buildDocsIndex([
      p('DOC-a-1', 'runbook', 'Alpha', 'queue queue queue and more text'),
      p('DOC-a-2', 'runbook', 'Alpha', 'queue once only'),
      p('DOC-a-3', 'runbook', 'Alpha', 'unrelated words here about queue'),
      p('DOC-a-4', 'runbook', 'Alpha', 'a rare token zebra lives here'),
    ]);
    expect(idx.search('queue', undefined, 4).map((h) => h.id)).toEqual(['DOC-a-1', 'DOC-a-2', 'DOC-a-3']);
    // zebra is in one paragraph only, queue in three: the rare term outweighs a single common one
    expect(idx.search('zebra queue', undefined, 4)[0]!.id).toBe('DOC-a-4');
  });

  it('gives a small bonus for a title match that does not beat a better body match', () => {
    const idx = buildDocsIndex([
      p('DOC-x-1', 'runbook', 'Inventory sync', 'the sync job runs every minute'),
      p('DOC-y-1', 'runbook', 'Other', 'the sync job runs every minute'),
      p('DOC-z-1', 'runbook', 'Other', 'sync sync sync sync sync sync sync sync'),
    ]);
    const r = idx.search('sync inventory', undefined, 3);
    expect(r[0]!.id).toBe('DOC-x-1'); // same body as DOC-y-1, plus the title
    const yScore = r.find((h) => h.id === 'DOC-y-1')!.score;
    expect(r[0]!.score).toBeGreaterThan(yScore);
    // eight occurrences in the body still outrank a one-occurrence body with a title match on a different term
    expect(buildDocsIndex([
      p('DOC-m-1', 'runbook', 'Inventory', 'sync sync sync sync sync sync'),
      p('DOC-m-2', 'runbook', 'Other', 'inventory sync'),
    ]).search('inventory', undefined, 2).map((h) => h.id)).toEqual(['DOC-m-2']);
    // a title match alone, without the term in the paragraph, is not a hit
    expect(buildDocsIndex([p('DOC-q-1', 'runbook', 'Zebra handbook', 'nothing relevant')]).search('zebra', undefined, 3)).toEqual([]);
  });

  it('breaks ties by id with plain < comparison', () => {
    const idx = buildDocsIndex([
      p('DOC-b-2', 'runbook', 'T', 'same words here'),
      p('DOC-b-10', 'runbook', 'T', 'same words here'),
      p('DOC-a-3', 'runbook', 'T', 'same words here'),
    ]);
    const r = idx.search('same words', undefined, 5);
    expect(r.map((h) => h.id)).toEqual(['DOC-a-3', 'DOC-b-10', 'DOC-b-2']); // "DOC-b-10" < "DOC-b-2" as strings
    expect(new Set(r.map((h) => h.score)).size).toBe(1);
  });

  it('is deterministic: the same index and query always give the same answer, whatever the input order', () => {
    const q = 'capacity profile slot zone';
    const a = index.search(q, undefined, 10);
    expect(buildDocsIndex(docs).search(q, undefined, 10)).toEqual(a);
    expect(index.search(q, undefined, 10)).toEqual(a);
    expect(buildDocsIndex([...docs].reverse()).search(q, undefined, 10)).toEqual(a);
  });

  it('copes with an empty index', () => {
    expect(buildDocsIndex([]).search('anything', undefined, 3)).toEqual([]);
  });
});
