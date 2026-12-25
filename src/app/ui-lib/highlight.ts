export interface Segment {
  text: string;
  /** True for a span the checker matched against the quote. */
  marked: boolean;
}

/**
 * Splits `text` into plain and marked segments. `spans` are [start, end) offsets into exactly this
 * string (the checker's normalised canonical text). Offsets are clamped to the text, empty and
 * overlapping spans are merged or dropped, so a bad span can never throw or duplicate text.
 * The result always joins back to `text`.
 */
export function highlightSegments(text: string, spans: ReadonlyArray<readonly [number, number]>): Segment[] {
  const clean = spans
    .map(([a, b]) => [Math.max(0, Math.min(text.length, Math.floor(a))), Math.max(0, Math.min(text.length, Math.floor(b)))] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged: Array<[number, number]> = [];
  for (const s of clean) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  const out: Segment[] = [];
  let pos = 0;
  for (const [a, b] of merged) {
    if (a > pos) out.push({ text: text.slice(pos, a), marked: false });
    out.push({ text: text.slice(a, b), marked: true });
    pos = b;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), marked: false });
  return out;
}
