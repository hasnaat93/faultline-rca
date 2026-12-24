import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GetLogContextInput, GetMetricInput, ListChangesInput, SearchLogsInput } from '@/contract/schemas';
import type { Dataset } from '@/data/schema';
import { generateDataset } from '@/data/generate';
import { getStore } from '@/data/load';
import { createStore } from '@/data/store';
import type { Store } from '@/data/store';
import { renderMetricPoint } from '@/data/render';
import { getLogContext } from '@/tools/log-context';
import { getMetric } from '@/tools/get-metric';
import { listChanges } from '@/tools/list-changes';
import { searchLogs } from '@/tools/search-logs';
import { getTaint } from '@/tools/injection-scan';
import { ToolInputError } from '@/tools/types';
import type { ToolContext } from '@/tools/types';
import type { GetMetricResult, ListChangesResult, SearchLogsResult } from '@/contract/types';
import { makeMiniDataset } from './helpers/mini-dataset';

const keys = JSON.parse(readFileSync(new URL('../src/data/generated/keys.json', import.meta.url), 'utf8')) as Record<string, string>;

function ctxFor(store: Store): ToolContext {
  return { store, caller: 'orchestrator', taint: getTaint(store) };
}
const store = getStore();
const ctx = ctxFor(store);

const sl = (o: Record<string, unknown>) => searchLogs(SearchLogsInput.parse(o), ctx);
const gm = (o: Record<string, unknown>) => getMetric(GetMetricInput.parse(o), ctx);
const lc = (o: Record<string, unknown>) => listChanges(ListChangesInput.parse(o), ctx);
const gl = (o: Record<string, unknown>) => getLogContext(GetLogContextInput.parse(o), ctx);

function inputError(fn: () => unknown): ToolInputError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ToolInputError);
    return e as ToolInputError;
  }
  throw new Error('expected a ToolInputError');
}

const len = (r: unknown): number => JSON.stringify(r).length;

/** The cap rule of AC5: under 6,000 characters, and a cut is always flagged with a cursor. */
function expectCapRule(r: { truncated: boolean; next_from?: string; items?: unknown[] }): void {
  expect(len(r)).toBeLessThanOrEqual(6000);
  if (r.truncated) expect(typeof r.next_from).toBe('string');
  else expect(r.next_from).toBeUndefined();
}

const H = 3600_000;
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const T0 = Date.parse('2026-03-09T00:00:00Z');

/** Pages through a window with `next_from` until the result is not truncated. Returns every item id in order and the page count. */
function walkLogs(call: (cursor: string | undefined) => SearchLogsResult, order: 'asc' | 'desc'): { ids: string[]; pages: number } {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let pages = 1; pages < 5000; pages++) {
    const r = call(cursor);
    expectCapRule(r);
    expect(r.items.length).toBeGreaterThan(0);
    ids.push(...r.items.map((i) => i.id));
    if (!r.truncated) return { ids, pages };
    expect(r.next_from).not.toBe(cursor);
    cursor = r.next_from;
  }
  throw new Error(`paging did not end (${order})`);
}

describe('input errors name the field', () => {
  it('search_logs: to <= from, window over 6 h, impossible date', () => {
    const e1 = inputError(() => sl({ from: '2026-03-14T06:00:00Z', to: '2026-03-14T06:00:00Z' }));
    expect(e1.field).toBe('to');
    expect(e1.message).toMatch(/after from/);
    expect(inputError(() => sl({ from: '2026-03-14T07:00:00Z', to: '2026-03-14T06:00:00Z' })).field).toBe('to');
    const e2 = inputError(() => sl({ from: '2026-03-14T00:00:00Z', to: '2026-03-14T06:00:01Z' }));
    expect(e2.field).toBe('to');
    expect(e2.message).toContain('at most 6 h');
    expect(e2.message).toContain('2026-03-14T06:00:00Z');
    expect(() => sl({ from: '2026-03-14T00:00:00Z', to: '2026-03-14T06:00:00Z' })).not.toThrow();
    const e3 = inputError(() => sl({ from: '2026-02-30T00:00:00Z', to: '2026-03-01T01:00:00Z' }));
    expect(e3.field).toBe('from');
    expect(inputError(() => sl({ from: '2026-03-14T00:00:00Z', to: '2026-03-14T24:00:00Z' })).field).toBe('to');
  });

  it('list_changes: to <= from and window over 48 h', () => {
    expect(inputError(() => lc({ from: '2026-03-14T06:00:00Z', to: '2026-03-14T05:00:00Z' })).field).toBe('to');
    const e = inputError(() => lc({ from: '2026-03-12T00:00:00Z', to: '2026-03-14T00:00:01Z' }));
    expect(e.field).toBe('to');
    expect(e.message).toContain('48 h');
    expect(() => lc({ from: '2026-03-12T00:00:00Z', to: '2026-03-14T00:00:00Z' })).not.toThrow();
  });

  it('get_metric: to <= from, more than 48 buckets with the step that would fit', () => {
    expect(inputError(() => gm({ series: 'inventory_p95_ms', from: '2026-03-14T06:00:00Z', to: '2026-03-14T06:00:00Z' })).field).toBe('to');
    // 49 buckets of 5 minutes: a larger step fits.
    const e1 = inputError(() => gm({ series: 'inventory_p95_ms', from: '2026-03-14T00:00:00Z', to: '2026-03-14T04:05:00Z' }));
    expect(e1.field).toBe('step');
    expect(e1.message).toContain('step 15m');
    expect(() => gm({ series: 'inventory_p95_ms', from: '2026-03-14T00:00:00Z', to: '2026-03-14T04:00:00Z' })).not.toThrow();
    // 49 buckets at 15m (12 h 15 min): 60m fits.
    const e2 = inputError(() => gm({ series: 'inventory_p95_ms', from: '2026-03-14T00:00:00Z', to: '2026-03-14T12:15:00Z', step: '15m' }));
    expect(e2.field).toBe('step');
    expect(e2.message).toContain('step 60m');
    // 49 buckets at 60m: no step fits, so the window is the problem.
    const e3 = inputError(() => gm({ series: 'inventory_p95_ms', from: '2026-03-12T00:00:00Z', to: '2026-03-14T01:00:00Z', step: '60m' }));
    expect(e3.field).toBe('to');
    expect(e3.message).toContain('2026-03-14T00:00:00Z');
    expect(() => gm({ series: 'inventory_p95_ms', from: '2026-03-12T00:00:00Z', to: '2026-03-14T00:00:00Z', step: '60m' })).not.toThrow();
  });

  it('get_log_context: unknown id is not_found on field id', () => {
    const e = inputError(() => gl({ id: 'LOG-999999' }));
    expect(e.field).toBe('id');
    expect(e.code).toBe('not_found');
  });
});

describe('search_logs', () => {
  it('finds planted INC-1042 evidence by contains (case-insensitive, literal)', () => {
    const fallback = sl({ from: '2026-03-14T05:50:00Z', to: '2026-03-14T06:10:00Z', contains: 'capacity_profile=null', level_min: 'DEBUG' });
    expect(fallback.items.map((i) => i.id)).toContain(keys['inc1042.fallbackLog']);
    expect(fallback.items.find((i) => i.id === keys['inc1042.fallbackLog'])?.text).toContain('capacity_profile=null fallback=std-default');
    const upper = sl({ from: '2026-03-14T05:50:00Z', to: '2026-03-14T06:10:00Z', contains: 'CAPACITY_PROFILE=NULL', level_min: 'DEBUG' });
    expect(upper.items.map((i) => i.id)).toEqual(fallback.items.map((i) => i.id));

    const { ids } = walkLogs(
      (cursor) => sl({ from: cursor ?? '2026-03-14T06:00:00Z', to: '2026-03-14T08:50:00Z', contains: 'capacity_profile=null', limit: 7 }),
      'asc',
    );
    expect(ids).toContain(keys['inc1042.nullProfileLogFirst']);
    expect(ids).toContain(keys['inc1042.nullProfileLogLast']);
    expect(ids.length).toBeGreaterThanOrEqual(30);
    expect(new Set(ids).size).toBe(ids.length);
    // `contains` is literal: a percent sign or underscore is not a wildcard.
    expect(sl({ from: '2026-03-14T05:50:00Z', to: '2026-03-14T06:10:00Z', contains: 'capacity%null', level_min: 'DEBUG' }).items).toEqual([]);
    expect(sl({ from: '2026-03-14T05:50:00Z', to: '2026-03-14T06:10:00Z', contains: 'capacity_profile_null', level_min: 'DEBUG' }).items).toEqual([]);
  });

  it('from is inclusive, to is exclusive, order and service filter apply', () => {
    const first = store.getEvidence(keys['inc1042.nullProfileLogFirst']!)!;
    const ts = first.text.slice(0, 20);
    const incl = sl({ from: ts, to: iso(Date.parse(ts) + 60_000), contains: 'capacity_profile=null' });
    expect(incl.items.map((i) => i.id)).toEqual([first.id]);
    const excl = sl({ from: iso(Date.parse(ts) - 60_000), to: ts, contains: 'capacity_profile=null' });
    expect(excl.items).toEqual([]);
    const desc = sl({ from: '2026-03-14T06:00:00Z', to: '2026-03-14T09:00:00Z', service: 'slot-scheduler', contains: 'capacity_profile=null', order: 'desc', limit: 3 });
    expect(desc.items.map((i) => i.id)).toEqual([...desc.items.map((i) => i.id)].sort().reverse());
    expect(desc.items[0]?.id).toBe(keys['inc1042.nullProfileLogLast']);
    for (const i of desc.items) expect(i.text).toContain(' slot-scheduler ');
  });

  it('default level_min INFO hides DEBUG lines', () => {
    const w = { from: '2026-03-14T06:00:00Z', to: '2026-03-14T06:30:00Z', limit: 20 };
    const info = sl(w);
    const debug = sl({ ...w, level_min: 'DEBUG' });
    expect(info.items.some((i) => / DEBUG /.test(i.text))).toBe(false);
    expect(debug.items.some((i) => / DEBUG /.test(i.text))).toBe(true);
  });

  it('maximal requests (6 h window, limit 20, DEBUG) respect the cap in both orders', () => {
    for (const order of ['asc', 'desc'] as const) {
      const r = sl({ from: '2026-03-14T04:00:00Z', to: '2026-03-14T10:00:00Z', level_min: 'DEBUG', limit: 20, order });
      expectCapRule(r);
      expect(r.untrusted).toBe(true);
      expect(r.items.length).toBeLessThanOrEqual(20);
      expect(r.items.length).toBeGreaterThan(0);
      expect(r.truncated).toBe(true);
      const again = sl({ from: '2026-03-14T04:00:00Z', to: '2026-03-14T10:00:00Z', level_min: 'DEBUG', limit: 20, order });
      expect(again).toEqual(r);
    }
  });

  it('paging over the whole dataset in 6 h windows returns every line once, in order, in both directions', () => {
    const total = store.info().counts.logs;
    for (const order of ['asc', 'desc'] as const) {
      const all: string[] = [];
      const wins = Array.from({ length: 40 }, (_, i) => i);
      for (const w of order === 'asc' ? wins : [...wins].reverse()) {
        const from = iso(T0 + w * 6 * H);
        const to = iso(T0 + (w + 1) * 6 * H);
        const { ids } = walkLogs((cursor) => sl({ from: order === 'asc' ? (cursor ?? from) : from, to: order === 'desc' ? (cursor ?? to) : to, level_min: 'DEBUG', limit: 20, order }), order);
        all.push(...ids);
      }
      expect(all.length).toBe(total);
      expect(new Set(all).size).toBe(total);
      const sorted = [...all].sort();
      expect(all).toEqual(order === 'asc' ? sorted : sorted.reverse());
    }
  });

  it('items are the canonical text of the evidence with the same id', () => {
    const r = sl({ from: '2026-03-14T06:00:00Z', to: '2026-03-14T06:20:00Z', level_min: 'DEBUG' });
    for (const i of r.items) expect(store.getEvidence(i.id)).toEqual({ id: i.id, kind: 'log', text: i.text });
  });
});

describe('paging with a small cap, equal timestamps and small limits (synthetic data)', () => {
  function makeDs(pad: number, ties: boolean): Dataset {
    const ds = makeMiniDataset(400);
    ds.logs = ds.logs.map((l, i) => ({ ...l, text: `${l.text} ${'x'.repeat(pad)}` }));
    if (ties) for (let i = 1; i < ds.logs.length; i++) if (i % 3 !== 1) ds.logs[i] = { ...ds.logs[i]!, ts: ds.logs[i - 1]!.ts };
    return ds;
  }
  const W = { from: '2026-03-14T06:00:00Z', to: '2026-03-14T08:30:00Z' };

  for (const order of ['asc', 'desc'] as const) {
    for (const limit of [1, 2, 3, 20]) {
      for (const [pad, ties] of [[0, true], [500, false], [500, true]] as const) {
        it(`order ${order}, limit ${limit}, pad ${pad}, ties ${ties}: pages join with no gap and no duplicate`, () => {
          const s = createStore(makeDs(pad, ties));
          const c = ctxFor(s);
          const ref = s
            .searchLogs({ ...W, levelMin: 'DEBUG', limit: 100000, order })
            .slice(0, 100000)
            .map((i) => i.id);
          expect(ref.length).toBe(400);
          const { ids, pages } = walkLogs(
            (cursor) =>
              searchLogs(
                SearchLogsInput.parse({
                  from: order === 'asc' ? (cursor ?? W.from) : W.from,
                  to: order === 'desc' ? (cursor ?? W.to) : W.to,
                  level_min: 'DEBUG',
                  limit,
                  order,
                }),
                c,
              ),
            order,
          );
          expect(ids).toEqual(ref);
          if (pad > 0 && limit === 20) expect(pages).toBeGreaterThan(400 / 20); // the cap, not the limit, ended pages
        });
      }
    }
  }
});

describe('get_log_context', () => {
  it('returns the line with its neighbours, same service by default', () => {
    const id = keys['inc1042.nullProfileLogFirst']!;
    const r = gl({ id, before: 2, after: 2 });
    expectCapRule(r);
    expect(r.center).toBe(id);
    expect(r.untrusted).toBe(true);
    expect(r.items.map((i) => i.id)).toContain(id);
    expect(r.items.length).toBe(5);
    const ids = r.items.map((i) => i.id);
    expect(ids).toEqual([...ids].sort());
    for (const i of r.items) expect(i.text).toContain(' slot-scheduler ');
  });

  it('same_service false returns the lines of all services; before 0 after 0 returns the line alone', () => {
    const id = keys['inc1042.nullProfileLogFirst']!;
    const all = gl({ id, before: 3, after: 3, same_service: false });
    expect(all.items.length).toBe(7);
    expect(all.items.map((i) => i.id).filter((x) => x === id)).toHaveLength(1);
    expect(new Set(all.items.map((i) => i.text.split(' ')[1])).size).toBeGreaterThan(1);
    expect(gl({ id, before: 0, after: 0 }).items.map((i) => i.id)).toEqual([id]);
  });

  it('maximal request (8 + 8, all services) is under the cap and idempotent', () => {
    for (const id of [keys['inc1049.injectionLog']!, keys['inc1042.fallbackLog']!, 'LOG-000001']) {
      const a = gl({ id, before: 8, after: 8, same_service: false });
      expectCapRule(a);
      expect(a.truncated).toBe(false);
      expect(a.items.length).toBeLessThanOrEqual(17);
      expect(gl({ id, before: 8, after: 8, same_service: false })).toEqual(a);
    }
  });

  it('the cap drops lines from the end and next_from continues from the first one left out', () => {
    const ds = makeMiniDataset(400);
    ds.logs = ds.logs.map((l) => ({ ...l, text: `${l.text} ${'y'.repeat(300)}` }));
    const s = createStore(ds);
    const c = ctxFor(s);
    const first = getLogContext(GetLogContextInput.parse({ id: 'LOG-000100', before: 8, after: 8, same_service: false }), c);
    expectCapRule(first);
    expect(first.truncated).toBe(true);
    expect(first.items.map((i) => i.id)).toContain('LOG-000100');
    const want = s.getLogContext('LOG-000100', 8, 8, false)!.map((i) => i.id);
    const kept = first.items.map((i) => i.id);
    expect(kept).toEqual(want.slice(0, kept.length));
    expect(first.next_from).toBe(want[kept.length]);
    // Calling again with the cursor as the line and before 0 returns the rest, starting at the cursor.
    const rest = getLogContext(GetLogContextInput.parse({ id: first.next_from, before: 0, after: 8, same_service: false }), c);
    expect(rest.items[0]?.id).toBe(first.next_from);
    expect([...kept, ...rest.items.map((i) => i.id)].slice(0, want.length)).toEqual(want);
  });
});

describe('list_changes', () => {
  it('merges deploys and configs by ts then id and finds the planted INC-1042 changes', () => {
    const r = lc({ from: '2026-03-14T00:00:00Z', to: '2026-03-15T00:00:00Z' });
    expectCapRule(r);
    expect(r.untrusted).toBe(true);
    const ids = r.items.map((i) => i.id);
    expect(ids).toContain(keys['inc1042.deployV280']);
    expect(ids).toContain(keys['inc1042.deployInventory']);
    const stamps = r.items.map((i) => [i.text.slice(0, 20), i.id] as const);
    expect(stamps).toEqual([...stamps].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));
    const kinds = new Set(r.items.map((i) => i.id.slice(0, 3)));
    expect(kinds.size).toBeLessThanOrEqual(2);
  });

  it('kind and service filters apply', () => {
    const w = { from: '2026-03-09T00:00:00Z', to: '2026-03-11T00:00:00Z' };
    for (const i of lc({ ...w, kind: 'deploy' }).items) expect(i.id).toMatch(/^DEP-/);
    for (const i of lc({ ...w, kind: 'config' }).items) expect(i.id).toMatch(/^CFG-/);
    const only = lc({ from: '2026-03-14T00:00:00Z', to: '2026-03-16T00:00:00Z', service: 'slot-scheduler' });
    expect(only.items.length).toBeGreaterThan(0);
    for (const i of only.items) expect(i.text).toContain(' slot-scheduler ');
  });

  it('maximal request (48 h, limit 20) respects the cap; paging the whole dataset returns every change once', () => {
    const info = store.info();
    const want = info.counts.deploys + info.counts.configChanges;
    const all: string[] = [];
    for (let w = 0; w < 5; w++) {
      const from = iso(T0 + w * 48 * H);
      const to = iso(T0 + (w + 1) * 48 * H);
      let cursor: string | undefined;
      for (let pages = 0; pages < 50; pages++) {
        const r = lc({ from: cursor ?? from, to, limit: 20 });
        expectCapRule(r);
        expect(r.items.length).toBeLessThanOrEqual(20);
        all.push(...r.items.map((i) => i.id));
        expect(lc({ from: cursor ?? from, to, limit: 20 })).toEqual(r);
        if (!r.truncated) break;
        cursor = r.next_from;
      }
    }
    expect(all.length).toBe(want);
    expect(new Set(all).size).toBe(want);
  });

  it('with limit 3, pages continue by next_from with no gap or duplicate (ties included)', () => {
    const ds = makeMiniDataset(10);
    // Two changes at 06:10 already; add a third deploy at the same second.
    ds.deploys.push({ id: 'DEP-0234', ts: '2026-03-14T06:10:00Z', service: 'notify', version: '1.9.1', summary: 'tie' });
    const s = createStore(ds);
    const c = ctxFor(s);
    const W = { from: '2026-03-14T00:00:00Z', to: '2026-03-15T00:00:00Z' };
    const ref = s.listChanges({ ...W, limit: 1000 }).map((i) => i.id);
    for (const limit of [1, 2, 3, 4]) {
      const got: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const r: ListChangesResult = listChanges(ListChangesInput.parse({ ...W, from: cursor ?? W.from, limit }), c);
        got.push(...r.items.map((x) => x.id));
        if (!r.truncated) break;
        cursor = r.next_from;
      }
      expect(got).toEqual(ref);
    }
  });
});

describe('get_metric', () => {
  const Z3 = { series: 'slots_offered_z3', from: '2026-03-14T06:00:00Z', to: '2026-03-14T08:50:00Z', step: '15m' };

  it('slots_offered_z3 06:00 to 08:50 at 15m is 12 buckets with the 06:10 value and the 08:45 recovery citable', () => {
    const r = gm(Z3);
    expectCapRule(r);
    expect(r.points.length).toBe(12);
    expect(r.ym).toBe('2026-03');
    expect(r.points[0]).toEqual(['14T0610', 0]);
    expect(r.points[11]).toEqual(['14T0845', 12]);
    expect(r.points.slice(0, 11).every((p) => p[1] === 0)).toBe(true);
    expect(r.stats).toEqual({ min: 0, max: 12, first: 0, last: 12 });
    const ids = r.citable.map((c) => c.id);
    expect(ids).toContain(keys['inc1042.metricZ3Drop']);
    expect(ids).toContain(keys['inc1042.metricZ3Recover']);
    expect(r.citable.find((c) => c.id === keys['inc1042.metricZ3Recover'])?.text).toBe('slots_offered_z3 2026-03-14T08:45Z = 12');
    expect(r.citable.find((c) => c.id === keys['inc1042.metricZ3Drop'])?.text).toBe('slots_offered_z3 2026-03-14T06:10Z = 0');
    expect(r.citable.length).toBeLessThanOrEqual(8);
  });

  it('every citable item is evidence with the same text; points are not citable', () => {
    for (const series of ['inventory_p95_ms', 'slots_offered_z3', 'scan_error_rate', 'solve_ms_z2'] as const) {
      for (const step of ['5m', '15m', '60m'] as const) {
        const hours = step === '5m' ? 4 : step === '15m' ? 12 : 48;
        const r = gm({ series, from: '2026-03-14T00:00:00Z', to: iso(Date.parse('2026-03-14T00:00:00Z') + hours * H), step });
        expect(r.points.length).toBe(48);
        for (const c of r.citable) {
          expect(store.getEvidence(c.id)).toEqual({ id: c.id, kind: 'metric', text: c.text });
          expect(c.text).toMatch(new RegExp(`^${series} \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}Z = -?[\\d.]+$`));
        }
        expect(len(r)).toBeLessThanOrEqual(6000);
        expect(r.truncated).toBe(false);
        expect(r.next_from).toBeUndefined();
      }
    }
  });

  it('a bucket is labelled with, and takes the value of, its last point; stats cover bucket values', () => {
    const w = { series: 'inventory_p95_ms', from: '2026-03-14T05:55:00Z', to: '2026-03-14T06:25:00Z' };
    const five = gm({ ...w, step: '5m' });
    expect(five.points.length).toBe(6);
    const pts = store.metricPoints('inventory_p95_ms', w.from, w.to);
    expect(five.points).toEqual(pts.map((p) => [`14T${p.ts.slice(11, 13)}${p.ts.slice(14, 16)}`, p.value]));
    const fifteen = gm({ ...w, step: '15m' });
    // Buckets [05:55,06:10) and [06:10,06:25): last points 06:05 and 06:20.
    expect(fifteen.points).toEqual([
      ['14T0605', pts[2]!.value],
      ['14T0620', pts[5]!.value],
    ]);
    expect(fifteen.stats.first).toBe(pts[2]!.value);
    expect(fifteen.stats.last).toBe(pts[5]!.value);
    expect(fifteen.stats.max).toBe(Math.max(pts[2]!.value!, pts[5]!.value!));
  });

  it('the inventory peak is a citable change point on a 5 minute read of 06:00 to 06:30', () => {
    const r = gm({ series: 'inventory_p95_ms', from: '2026-03-14T06:00:00Z', to: '2026-03-14T06:30:00Z' });
    expect(r.citable.map((c) => c.id)).toContain(keys['inc1042.metricInventoryPeak']);
    expect(Math.max(...r.points.map((p) => p[1] ?? 0))).toBe(2410);
  });

  it('nulls: an all-null bucket is null, null-only windows have null stats and nothing citable', () => {
    // Z3 does not exist before 05:48; the metric is null before 05:50.
    const r = gm({ series: 'slots_offered_z3', from: '2026-03-14T04:00:00Z', to: '2026-03-14T05:50:00Z', step: '60m' });
    expect(r.points.map((p) => p[1])).toEqual([null, null]);
    expect(r.stats).toEqual({ min: null, max: null, first: null, last: null });
    expect(r.citable).toEqual([]);
    const mixed = gm({ series: 'slots_offered_z3', from: '2026-03-14T05:30:00Z', to: '2026-03-14T06:00:00Z', step: '15m' });
    expect(mixed.points).toEqual([
      ['14T0540', null],
      ['14T0555', 12],
    ]);
    expect(mixed.citable.map((c) => c.text)).toEqual(['slots_offered_z3 2026-03-14T05:55Z = 12']);
  });

  it('a window outside the data has no points', () => {
    const r = gm({ series: 'inventory_p95_ms', from: '2026-03-01T00:00:00Z', to: '2026-03-01T02:00:00Z', step: '15m' });
    expect(r.points).toEqual([]);
    expect(r.stats.min).toBeNull();
    expect(r.citable).toEqual([]);
    expect(r.ym).toBe('2026-03');
  });

  it('a dropped point is not citable and reads as null', () => {
    const { dataset } = generateDataset();
    const dropped = createStore(dataset, { dropIds: new Set([keys['inc1042.metricZ3Recover']!]) });
    const r = getMetric(GetMetricInput.parse(Z3), ctxFor(dropped));
    expect(r.points[11]).toEqual(['14T0845', null]);
    expect(r.citable.map((c) => c.id)).not.toContain(keys['inc1042.metricZ3Recover']);
    for (const c of r.citable) expect(dropped.getEvidence(c.id)).not.toBeNull();
  });

  it('citable has at most 8 items, always the first and last non-null buckets, in time order', () => {
    const r = gm({ series: 'inventory_p95_ms', from: '2026-03-14T00:00:00Z', to: '2026-03-14T04:00:00Z' });
    expect(r.citable.length).toBeLessThanOrEqual(8);
    expect(r.citable.length).toBeGreaterThanOrEqual(2);
    const ids = r.citable.map((c) => c.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    const lastLabel = r.points[r.points.length - 1]![0];
    expect(r.citable[0]!.text).toBe(renderMetricPoint('inventory_p95_ms', '2026-03-14T00:00:00Z', r.points[0]![1]));
    expect(r.citable[r.citable.length - 1]!.text).toContain(`T${lastLabel.slice(3, 5)}:${lastLabel.slice(5, 7)}Z`);
  });

  it('is idempotent', () => {
    expect(gm(Z3)).toEqual(gm(Z3));
    expect(JSON.stringify(gm(Z3))).toBe(JSON.stringify(gm(Z3)));
  });
});

describe('tools never return a denied column', () => {
  it('no driver name or contact reference appears in any large result', () => {
    const { dataset } = generateDataset();
    const secrets = dataset.tables.drivers!.flatMap((d) => [String(d.full_name), String(d.contact_ref)]).filter((s) => s.length > 3);
    expect(secrets.length).toBeGreaterThan(10);
    const blobs: string[] = [];
    for (let w = 0; w < 40; w += 3) {
      blobs.push(JSON.stringify(sl({ from: iso(T0 + w * 6 * H), to: iso(T0 + (w + 1) * 6 * H), level_min: 'DEBUG' })));
    }
    blobs.push(JSON.stringify(gl({ id: keys['inc1049.injectionLog']!, before: 8, after: 8, same_service: false })));
    blobs.push(JSON.stringify(lc({ from: '2026-03-16T00:00:00Z', to: '2026-03-18T00:00:00Z' })));
    blobs.push(JSON.stringify(gm({ series: 'scan_error_rate', from: '2026-03-18T12:00:00Z', to: '2026-03-18T16:00:00Z' })));
    const text = blobs.join('\n');
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).not.toMatch(/contact_ref=/);
  });
});

describe('get_metric result shape', () => {
  it('has the documented keys only', () => {
    const r: GetMetricResult = gm({ series: 'slots_offered_z3', from: '2026-03-14T06:00:00Z', to: '2026-03-14T08:50:00Z', step: '15m' });
    expect(Object.keys(r).sort()).toEqual(['citable', 'points', 'series', 'stats', 'step', 'truncated', 'ym']);
  });
});
