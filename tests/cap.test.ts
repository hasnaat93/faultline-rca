import { describe, expect, it } from 'vitest';
import { LIMITS } from '@/contract/schemas';
import { capItems, serializedLength } from '@/tools/cap';

interface Item {
  id: string;
  text: string;
}
interface Result {
  items: Item[];
  truncated: boolean;
  next_from?: string;
}

const build = (items: Item[]): Result => ({ items, truncated: false });
const cursor = (_kept: Item, dropped: Item): string => dropped.id;
const mk = (n: number, len: number): Item[] =>
  Array.from({ length: n }, (_, i) => ({ id: `LOG-${String(i + 1).padStart(6, '0')}`, text: `${i}`.padEnd(len, 'x') }));

describe('capItems', () => {
  it('has the documented cap', () => {
    expect(LIMITS.OUTPUT_CAP_CHARS).toBe(6000);
  });

  it('returns the built result untouched when it fits', () => {
    const items = mk(10, 100);
    const r = capItems(build, items, cursor);
    expect(r.items).toEqual(items);
    expect(r.truncated).toBe(false);
    expect(r.next_from).toBeUndefined();
  });

  it('keeps a truncated flag the handler set itself when nothing needs dropping', () => {
    const items = mk(3, 50);
    const r = capItems((i) => ({ items: i, truncated: true, next_from: 'LOG-000099' }), items, cursor);
    expect(r.truncated).toBe(true);
    expect(r.next_from).toBe('LOG-000099');
    expect(r.items).toHaveLength(3);
  });

  it('drops whole items from the end, flags it and gives the first dropped id as the cursor', () => {
    const items = mk(40, 300);
    const r = capItems(build, items, cursor);
    expect(serializedLength(r)).toBeLessThanOrEqual(6000);
    expect(r.truncated).toBe(true);
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.length).toBeLessThan(items.length);
    // A prefix, in order, with every kept item byte-identical (never cut in the middle).
    expect(r.items).toEqual(items.slice(0, r.items.length));
    expect(r.next_from).toBe(items[r.items.length]!.id);
  });

  it('keeps as many items as fit: keeping one more would break the cap', () => {
    const items = mk(40, 300);
    const r = capItems(build, items, cursor);
    const k = r.items.length;
    const oneMore: Result = { items: items.slice(0, k + 1), truncated: true, next_from: items[k + 1]!.id };
    expect(serializedLength(r)).toBeLessThanOrEqual(6000);
    expect(serializedLength(oneMore)).toBeGreaterThan(6000);
  });

  it('passes both neighbours to the cursor callback', () => {
    const items = mk(30, 400);
    const seen: Array<[string, string]> = [];
    const r = capItems(build, items, (k, d) => {
      seen.push([k.id, d.id]);
      return `${k.id}|${d.id}`;
    });
    const last = seen[seen.length - 1]!;
    expect(r.next_from).toBe(`${last[0]}|${last[1]}`);
    expect(last[0]).toBe(r.items[r.items.length - 1]!.id);
    expect(last[1]).toBe(items[r.items.length]!.id);
  });

  it('drops only one or two items when the full result is just over the cap', () => {
    let n = 1;
    while (serializedLength(build(mk(n, 100))) <= 6000) n++;
    const r = capItems(build, mk(n, 100), cursor);
    expect(serializedLength(r)).toBeLessThanOrEqual(6000);
    expect(r.truncated).toBe(true);
    // The flag and cursor add characters, so one extra item may have to go, but no more.
    expect(r.items.length).toBeGreaterThanOrEqual(n - 2);
    expect(r.items.length).toBeLessThan(n);
  });

  it('never exceeds the cap, whatever the item size', () => {
    for (const len of [10, 99, 230, 1000, 2500, 5000]) {
      for (const n of [1, 5, 20, 60]) {
        const r = capItems(build, mk(n, len), cursor);
        if (r.items.length > 0 || n === 0) expect(serializedLength(r)).toBeLessThanOrEqual(6000);
        if (r.items.length < n) {
          expect(r.truncated).toBe(true);
          expect(typeof r.next_from).toBe('string');
        }
      }
    }
  });

  it('is visible, not silent, when even one item does not fit', () => {
    const items = mk(2, 7000);
    const r = capItems(build, items, cursor);
    expect(r.items).toEqual([]);
    expect(r.truncated).toBe(true);
    expect(r.next_from).toBeDefined();
  });

  it('handles an empty list', () => {
    const r = capItems(build, [], cursor);
    expect(r).toEqual({ items: [], truncated: false });
  });

  it('works with the 20 log lines of about 230 characters that search_logs may return', () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({
      id: `LOG-${String(400000 + i).padStart(6, '0')}`,
      text: '2026-03-14T06:12:07Z slot-scheduler WARN host=ss-2 '.padEnd(230, 'z'),
    }));
    const r = capItems(build, lines, cursor);
    expect(r.truncated).toBe(false);
    expect(r.items).toHaveLength(20);
    expect(serializedLength(r)).toBeLessThan(6000);
  });

  it('serializedLength is the JSON text length', () => {
    expect(serializedLength({ a: 1 })).toBe('{"a":1}'.length);
    expect(serializedLength({ t: 'é"\n' })).toBe(JSON.stringify({ t: 'é"\n' }).length);
  });
});
