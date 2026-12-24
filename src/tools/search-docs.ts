import { LIMITS, type SearchDocsArgs } from '../contract/schemas';
import type { SearchDocsResult } from '../contract/types';
import { capItems } from './cap';
import { citable } from './citable';
import type { ToolContext } from './types';

const MAX_CHARS = LIMITS.search_docs.paragraphChars;

/**
 * At most `MAX_CHARS` characters, ending in an ellipsis when cut, so a cut is visible. The
 * canonical text is unchanged: `get_evidence` returns the whole paragraph. The citation checker
 * (docs/plan.md 3.5) reads `...` and the ellipsis character as a gap in a quote, which is why
 * the ellipsis is that character; a quote that stops before it matches the full text.
 */
export function clipParagraph(text: string): string {
  return text.length <= MAX_CHARS ? text : `${text.slice(0, MAX_CHARS - 1)}\u2026`;
}

/** Handler for search_docs (docs/plan.md 3.6). Term-frequency ranking, best first. */
export function searchDocs(input: SearchDocsArgs, ctx: ToolContext): SearchDocsResult {
  const hits = ctx.store.searchDocs({ query: input.query, kind: input.kind, limit: input.limit });
  // `scan` is decided on the full paragraph (by id), whatever part of it is shown.
  const items = hits.map((h) => citable(h.id, clipParagraph(h.text), ctx.taint));
  return capItems<(typeof items)[number], SearchDocsResult>(
    (kept) => ({ untrusted: true, items: kept, truncated: false }),
    items,
    (_lastKept, firstDropped) => firstDropped.id,
  );
}
