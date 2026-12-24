import { notImplemented } from '../util/stable';

/** Quote limits (docs/plan.md 3.5). */
export const QUOTE_MIN_SEGMENT = 6;
export const QUOTE_MIN_TOTAL = 12;
export const QUOTE_MAX_TOTAL = 240;

/** Unicode NFC, every run of whitespace (including newlines) to one space, trimmed. Applied to quote and canonical text. */
export function normalize(_s: string): string {
  return notImplemented('normalize');
}

/** Splits a quote on gaps written as `...` or the single character ellipsis; segments are normalised and non-empty. */
export function splitQuote(_quote: string): string[] {
  return notImplemented('splitQuote');
}

export type QuoteMatch =
  | { ok: true; spans: Array<[number, number]> }
  | { ok: false; reason: 'too_short' | 'missing' };

/**
 * Matches a quote against a canonical text. Both are normalised first, offsets refer to the
 * normalised text. Case-sensitive and exact otherwise. Segments must each be >= 6 characters,
 * total of segments >= 12, total length <= 240, and appear in order without overlapping.
 */
export function matchQuote(_canonicalText: string, _quote: string): QuoteMatch {
  return notImplemented('matchQuote');
}
