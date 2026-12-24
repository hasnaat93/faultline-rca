import { LIMITS } from '../contract/schemas';

/** Length of the JSON text of a result, the number the 6,000 character cap is measured in. */
export function serializedLength(result: unknown): number {
  return JSON.stringify(result).length;
}

/**
 * Output cap (docs/plan.md 3.6). Total serialised output is at most `LIMITS.OUTPUT_CAP_CHARS`
 * (6,000). `build` turns a list of items into the full result. If the result for all items fits,
 * it is returned as built (so a `truncated` flag the handler set itself is kept). Otherwise whole
 * items are dropped from the END until the result, now carrying `truncated: true` and
 * `next_from: cursorOf(lastKept, firstDropped)`, fits. Nothing is cut from the middle of an item
 * and nothing is dropped without the flag.
 *
 * If not even the first item fits, the result has no items, `truncated: true`, and
 * `next_from: cursorOf(first, first)`. That cannot happen with the limits in `LIMITS` (AC5 checks
 * the maximal request of every tool); it is handled so that the cap is never exceeded by an
 * oversized item alone and the omission is still visible.
 */
export function capItems<T extends { id: string }, R extends { truncated: boolean; next_from?: string }>(
  build: (items: T[]) => R,
  items: T[],
  cursorOf: (lastKept: T, firstDropped: T) => string,
): R {
  const cap = LIMITS.OUTPUT_CAP_CHARS;
  const full = build(items);
  if (items.length === 0 || serializedLength(full) <= cap) return full;
  for (let keep = items.length - 1; keep >= 0; keep--) {
    const kept = items.slice(0, keep);
    const result: R = { ...build(kept), truncated: true, next_from: cursorOf(kept[keep - 1] ?? items[0]!, items[keep]!) };
    if (serializedLength(result) <= cap) return result;
  }
  // Even an empty list is over the cap (the fixed part of the result is too big): return it flagged.
  return { ...build([]), truncated: true, next_from: cursorOf(items[0]!, items[0]!) };
}
