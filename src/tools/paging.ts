import type { Paged } from '../contract/types';
import { formatTs, parseTs } from '../util/time';
import { capItems } from './cap';
import { ToolInputError } from './types';

/**
 * Parses and checks a `from`/`to` pair (`to` exclusive). Throws a field-level `ToolInputError`
 * for a time that does not exist on the calendar (the schema only checks the shape), for
 * `to <= from`, and, if `maxMs` is given, for a window longer than that.
 */
export function parseWindow(from: string, to: string, maxMs?: number, maxLabel?: string): { fromMs: number; toMs: number } {
  const check = (field: 'from' | 'to', value: string): number => {
    const ms = parseTs(value);
    if (Number.isNaN(ms) || formatTs(ms) !== value) {
      throw new ToolInputError(field, `${field} is not a real calendar time: ${value}`);
    }
    return ms;
  };
  const fromMs = check('from', from);
  const toMs = check('to', to);
  if (toMs <= fromMs) throw new ToolInputError('to', `to must be after from (from=${from}, to=${to})`);
  if (maxMs !== undefined && toMs - fromMs > maxMs) {
    const hours = Math.round(((toMs - fromMs) / 3600_000) * 100) / 100;
    throw new ToolInputError(
      'to',
      `window is ${hours} h, at most ${maxLabel ?? `${maxMs / 3600_000} h`} allowed; use to <= ${formatTs(fromMs + maxMs)} or a later from`,
    );
  }
  return { fromMs, toMs };
}

/**
 * Pages a list of `{ id, ts }` items, then applies the 6,000 character cap (`capItems`) and sets
 * the cursor. `all` is what the store returned for a query run with the tool's maximum `limit`
 * (so at most `fetchLimit + 1` items); `limit` is what the caller asked for.
 *
 * Cursor: a timestamp, never an id. Ascending: `next_from` is the `ts` of the first item that was
 * left out; continue with `from = next_from`. Descending: `next_from` is one second after the
 * `ts` of the first item left out; continue with `to = next_from` (`to` is exclusive).
 *
 * Several lines can share one second (up to four in the generated data). The boundary is moved
 * back past a group of equal timestamps, so the cursor neither repeats a returned item nor skips
 * one that was not returned. A page can therefore hold a little fewer than `limit` items. If one
 * group of equal timestamps starts the page and is cut by `limit`, the page is extended to the end
 * of the group instead (so a small `limit` still makes progress); that is the only way a page can
 * hold more than `limit` items, and the cap still applies. If a group fills the whole fetched list
 * the boundary is left where it is.
 */
export function pageByTs<T extends { id: string; ts: string }, R extends Paged & { items: unknown[] }>(
  all: readonly T[],
  limit: number,
  fetchLimit: number,
  order: 'asc' | 'desc',
  build: (kept: T[]) => R,
): R {
  const cursorOf = (dropped: T): string => (order === 'asc' ? dropped.ts : formatTs(parseTs(dropped.ts) + 1000));
  const settle = (k: number, mayExtend: boolean): number => {
    if (k >= all.length) return k;
    let j = k;
    while (j > 0 && all[j - 1]!.ts === all[k]!.ts) j--;
    if (j > 0) return j;
    if (!mayExtend) return k;
    let e = k;
    while (e < all.length && all[e]!.ts === all[k]!.ts) e++;
    // A group that reaches the end of the list is the end of the data only if the list was not cut by the fetch limit.
    return e < all.length || all.length <= fetchLimit ? e : k;
  };
  const flagged = (items: T[], k: number): R => {
    const r = build(items);
    return k < all.length ? { ...r, truncated: true, next_from: cursorOf(all[k]!) } : r;
  };

  const k = settle(Math.min(all.length, limit), true);
  const capped = capItems((items: T[]) => flagged(items, k), all.slice(0, k), (_kept, dropped) => cursorOf(dropped));
  const kept = capped.items.length;
  if (kept >= k) return capped;
  // The cap dropped more than the limit did: settle the boundary again, never forward.
  const k2 = settle(kept, false);
  return flagged(all.slice(0, k2), k2);
}
