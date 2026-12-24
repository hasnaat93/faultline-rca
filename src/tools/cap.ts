import { notImplemented } from '../util/stable';

/**
 * Output cap (docs/plan.md 3.6). Total serialised output is at most `LIMITS.OUTPUT_CAP_CHARS`
 * (6,000). If a result would exceed it, whole items are dropped from the END, never from the
 * middle, and the result carries `truncated: true` and `next_from`, so nothing is hidden silently.
 */
export function capItems<T extends { id: string }, R extends { truncated: boolean; next_from?: string }>(
  _build: (items: T[]) => R,
  _items: T[],
  _cursorOf: (lastKept: T, firstDropped: T) => string,
): R {
  return notImplemented('capItems');
}
