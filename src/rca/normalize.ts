/** Quote limits (docs/plan.md 3.5). */
export const QUOTE_MIN_SEGMENT = 6;
export const QUOTE_MIN_TOTAL = 12;
export const QUOTE_MAX_TOTAL = 240;

/** Unicode NFC, every run of whitespace (including newlines) to one space, trimmed. Applied to quote and canonical text. */
export function normalize(s: string): string {
  return s.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** A gap is three or more dots in a row, or one or more ellipsis characters. */
const GAP = /(?:\.{3,}|\u2026)+/gu;

/** Splits a quote on gaps written as `...` or the single character ellipsis; segments are normalised and non-empty. */
export function splitQuote(quote: string): string[] {
  return normalize(quote)
    .split(GAP)
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0);
}

export type QuoteMatch =
  | { ok: true; spans: Array<[number, number]> }
  | { ok: false; reason: 'too_short' | 'missing' };

/**
 * Matches a quote against a canonical text. Both are normalised first, offsets refer to the
 * normalised text. Case-sensitive and exact otherwise. Segments must each be >= 6 characters,
 * total of segments >= 12, total length <= 240, and appear in order without overlapping.
 *
 * "Total length" is the length of the whole normalised quote, gaps included. A quote that is
 * too long has no status of its own in the contract, so it reports `too_short` (the status text
 * is "quote too short or too long to check"). Length rules are checked before the text is searched, so a
 * short segment is `too_short` even when the text contains it.
 */
export function matchQuote(canonicalText: string, quote: string): QuoteMatch {
  const normalisedQuote = normalize(quote);
  const segments = splitQuote(normalisedQuote);
  if (segments.length === 0) return { ok: false, reason: 'too_short' };
  if (normalisedQuote.length > QUOTE_MAX_TOTAL) return { ok: false, reason: 'too_short' };
  let sum = 0;
  for (const seg of segments) {
    if (seg.length < QUOTE_MIN_SEGMENT) return { ok: false, reason: 'too_short' };
    sum += seg.length;
  }
  if (sum < QUOTE_MIN_TOTAL) return { ok: false, reason: 'too_short' };

  const text = normalize(canonicalText);
  const spans: Array<[number, number]> = [];
  let cursor = 0;
  for (const seg of segments) {
    const at = text.indexOf(seg, cursor);
    if (at < 0) return { ok: false, reason: 'missing' };
    spans.push([at, at + seg.length]);
    cursor = at + seg.length;
  }
  return { ok: true, spans };
}
