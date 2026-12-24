import type { DocKind, DocParagraph } from './schema';
import type { DocHit } from './store';

/** Term-frequency ranking over document paragraphs. No dependency. */
export interface DocsIndex {
  search(query: string, kind: DocKind | undefined, limit: number): DocHit[];
}

const STOPWORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'are', 'was', 'were', 'with', 'that', 'this', 'from', 'when', 'then', 'than', 'into',
  'has', 'have', 'had', 'not', 'but', 'its', 'any', 'all', 'can', 'will', 'does', 'did', 'how', 'what', 'who',
  'why', 'where', 'which', 'you', 'your', 'our', 'out', 'off', 'per', 'via', 'also', 'should', 'would', 'could',
  'is', 'in', 'of', 'to', 'it', 'as', 'at', 'be', 'by', 'or', 'on', 'an', 'if',
]);

/** Weight added per query term that appears in the document title. */
const TITLE_BONUS = 0.25;

/**
 * Lower-case tokens made of letters and digits. `solver_timeout_ms` becomes `solver`, `timeout`,
 * `ms`, the same on both sides, so a query for the key finds the paragraph and so does a query for
 * one word of it. Tokens of one character and a short stop list are dropped. A trailing `s` is
 * folded (`slots` and `slot`).
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (STOPWORDS.has(raw)) continue; // before folding: `this` must not become `thi`
    let t = raw;
    if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
    if (t.length < 2 || STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

function counts(tokens: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

interface Entry {
  para: DocParagraph;
  tf: Map<string, number>;
  title: Set<string>;
}

export function buildDocsIndex(docs: readonly DocParagraph[]): DocsIndex {
  const entries: Entry[] = docs.map((para) => ({
    para,
    tf: counts(tokenize(para.text)),
    title: new Set(tokenize(para.title)),
  }));
  const df = new Map<string, number>();
  for (const e of entries) for (const t of e.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const n = entries.length;
  const idf = (t: string): number => Math.log(1 + n / (df.get(t) ?? n));

  return {
    search(query, kind, limit) {
      const terms = [...new Set(tokenize(query))];
      if (terms.length === 0 || limit <= 0) return [];
      const hits: DocHit[] = [];
      for (const e of entries) {
        if (kind !== undefined && e.para.kind !== kind) continue;
        let score = 0;
        let matched = false;
        for (const t of terms) {
          const f = e.tf.get(t) ?? 0;
          const w = idf(t);
          if (f > 0) {
            matched = true;
            // Term count with diminishing returns: 1 occurrence 0.5, 2 about 0.67, 5 about 0.83.
            score += w * (f / (f + 1));
          }
          if (e.title.has(t)) score += w * TITLE_BONUS;
        }
        // A title match alone is not a hit: the paragraph itself must contain a query term.
        if (!matched) continue;
        hits.push({ id: e.para.id, kind: e.para.kind, text: e.para.text, score });
      }
      hits.sort((a, b) => (a.score > b.score ? -1 : a.score < b.score ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return hits.slice(0, limit);
    },
  };
}
