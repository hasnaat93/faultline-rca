import { describe, expect, it } from 'vitest';
import { createStore } from '@/data/store';
import type { Store } from '@/data/store';
import { applyDrops } from '@/data/drop';
import { renderConfig, renderLog, renderRow } from '@/data/render';
import { TABLES, TABLE_NAMES, allowedColumns } from '@/data/schema';
import { metricId } from '@/evidence/ids';
import { makeLargeDataset, makeMiniDataset } from './helpers/mini-dataset';

const ds = makeMiniDataset(400);
const store: Store = createStore(ds, { datasetHash: 'abc123' });

const W_FROM = '2026-03-14T06:00:00Z';
const W_TO = '2026-03-14T09:00:00Z';

describe('store.info', () => {
  it('reports counts, allowed columns only, and the dataset hash', () => {
    const info = store.info();
    expect(info.datasetHash).toBe('abc123');
    expect(info.counts).toEqual({ logs: 400, deploys: 3, configChanges: 3, docs: ds.docs.length });
    expect(info.tables.map((t) => t.table)).toEqual([...TABLE_NAMES]);
    const drivers = info.tables.find((t) => t.table === 'drivers');
    expect(drivers?.columns).toEqual(['driver_id', 'depot_id', 'zone_id']);
    expect(drivers?.rows).toBe(3);
    expect(info.from).toBe(ds.meta.start);
    expect(info.services).toHaveLength(6);
    expect(info.series).toHaveLength(11);
    expect(createStore(ds).info().datasetHash).toBeNull();
  });
});

describe('store.getEvidence', () => {
  it('returns canonical text for a log', () => {
    const l = ds.logs[2]!;
    expect(store.getEvidence('LOG-000003')).toEqual({ id: 'LOG-000003', kind: 'log', text: renderLog(l) });
    expect(store.getEvidence('LOG-000003')!.text).toContain('capacity_profile=null');
  });

  it('returns deploys and configs', () => {
    expect(store.getEvidence('DEP-0232')).toEqual({
      id: 'DEP-0232',
      kind: 'deploy',
      text: '2026-03-14T06:10:00Z deploy slot-scheduler v2.8.0: read capacity profiles from the zones table',
    });
    const c = store.getEvidence('CFG-0420');
    expect(c?.kind).toBe('config');
    expect(c?.text).toBe(renderConfig(ds.configChanges[1]!));
    expect(c?.text).toBe('2026-03-14T06:10:00Z config route-planner solver_timeout_ms: 30000 -> 3000 by ops.jlee (OPS-2291)');
  });

  it('returns a metric point with a value, and refuses nulls and off-grid ids', () => {
    expect(store.getEvidence(metricId('inventory_p95_ms', '20260314T0600'))).toEqual({
      id: 'MET-inventory_p95_ms-20260314T0600',
      kind: 'metric',
      text: 'inventory_p95_ms 2026-03-14T06:00Z = 180',
    });
    expect(store.getEvidence('MET-inventory_p95_ms-20260314T0730')?.text).toContain('= 2');
    // index 4 of slots_offered_z3 is a gap: a null point is not evidence
    expect(store.getEvidence('MET-slots_offered_z3-20260314T0620')).toBeNull();
    expect(store.getEvidence('MET-slots_offered_z3-20260314T0625')?.text).toBe('slots_offered_z3 2026-03-14T06:25Z = 0');
    // a series with all nulls
    expect(store.getEvidence('MET-scan_error_rate-20260314T0600')).toBeNull();
    // not on the 5 minute grid, impossible date, unknown series, before the data starts
    expect(store.getEvidence('MET-inventory_p95_ms-20260314T0602')).toBeNull();
    expect(store.getEvidence('MET-inventory_p95_ms-20260230T0600')).toBeNull();
    expect(store.getEvidence('MET-nope-20260314T0600')).toBeNull();
    expect(store.getEvidence('MET-inventory_p95_ms-20260101T0600')).toBeNull();
  });

  it('returns a row with the primary key and no denied columns', () => {
    expect(store.getEvidence('ROW-zones-Z3')).toEqual({
      id: 'ROW-zones-Z3',
      kind: 'row',
      text: 'zones{zone_id=Z3, name=Harbour Row, depot_id=D2, capacity_profile_id=null, created_at=2026-03-14T05:48:00Z, updated_at=2026-03-14T05:48:00Z}',
    });
    const d = store.getEvidence('ROW-drivers-D07');
    expect(d?.text).toBe('drivers{driver_id=D07, depot_id=D2, zone_id=Z3}');
    expect(d?.text).not.toMatch(/Driver 07|REF-/);
    // numeric primary key
    expect(store.getEvidence('ROW-orders-1004')?.kind).toBe('row');
    expect(store.getEvidence('ROW-orders-9999')).toBeNull();
    expect(store.getEvidence('ROW-nosuchtable-1')).toBeNull();
    expect(store.getEvidence('ROW-zones-Z9')).toBeNull();
  });

  it('returns a document paragraph', () => {
    const p = ds.docs.find((d) => d.id === 'DOC-rb-slots-2')!;
    expect(store.getEvidence('DOC-rb-slots-2')).toEqual({ id: 'DOC-rb-slots-2', kind: 'doc', text: p.text });
    expect(store.getEvidence('DOC-rb-slots-99')).toBeNull();
  });

  it('answers null for unknown or malformed ids', () => {
    for (const id of ['LOG-999999', 'DEP-9999', 'CFG-9999', 'nonsense', '', "LOG-000001'; DROP TABLE logs"]) {
      expect(store.getEvidence(id)).toBeNull();
    }
  });
});

describe('store.searchLogs', () => {
  const base = { from: W_FROM, to: W_TO, levelMin: 'DEBUG' as const, limit: 1000, order: 'asc' as const };

  it('uses from inclusive and to exclusive', () => {
    const all = store.searchLogs(base);
    expect(all[0]!.ts).toBe('2026-03-14T06:00:00Z');
    // line 1 is at 06:00:00, line 4 at 06:01:00
    const r = store.searchLogs({ ...base, from: '2026-03-14T06:00:20Z', to: '2026-03-14T06:01:00Z' });
    expect(r.map((x) => x.id)).toEqual(['LOG-000002', 'LOG-000003']);
    expect(store.searchLogs({ ...base, from: W_TO, to: W_TO })).toEqual([]);
  });

  it('returns canonical text and the id, ts, service and level fields', () => {
    const [first] = store.searchLogs({ ...base, limit: 1 });
    expect(first).toEqual({
      id: 'LOG-000001',
      ts: ds.logs[0]!.ts,
      service: ds.logs[0]!.service,
      level: ds.logs[0]!.level,
      text: renderLog(ds.logs[0]!),
    });
  });

  it('returns limit + 1 so the caller can see there is more, and orders asc or desc', () => {
    const r = store.searchLogs({ ...base, limit: 5 });
    expect(r).toHaveLength(6);
    expect(r.map((x) => x.id)).toEqual(['LOG-000001', 'LOG-000002', 'LOG-000003', 'LOG-000004', 'LOG-000005', 'LOG-000006']);
    const d = store.searchLogs({ ...base, limit: 3, order: 'desc' });
    expect(d.map((x) => x.id)).toEqual(['LOG-000400', 'LOG-000399', 'LOG-000398', 'LOG-000397']);
    expect(store.searchLogs({ ...base, limit: 1000 })).toHaveLength(400);
  });

  it('filters by service', () => {
    const r = store.searchLogs({ ...base, service: 'notify', limit: 1000 });
    expect(r.length).toBeGreaterThan(30);
    expect(r.every((x) => x.service === 'notify')).toBe(true);
    expect(r.length).toBe(ds.logs.filter((l) => l.service === 'notify').length);
  });

  it('filters by minimum level using the rank DEBUG < INFO < WARN < ERROR', () => {
    const rank = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
    for (const lvl of ['INFO', 'WARN', 'ERROR'] as const) {
      const r = store.searchLogs({ ...base, levelMin: lvl });
      expect(r.length).toBe(ds.logs.filter((l) => rank[l.level] >= rank[lvl]).length);
      expect(r.every((x) => rank[x.level] >= rank[lvl])).toBe(true);
    }
    expect(store.searchLogs({ ...base, levelMin: 'DEBUG' }).length).toBeGreaterThan(store.searchLogs({ ...base, levelMin: 'INFO' }).length);
  });

  it('matches `contains` as a case-insensitive substring of the canonical text', () => {
    expect(store.searchLogs({ ...base, contains: 'solver timeout' }).map((x) => x.id)).toEqual(['LOG-000007']);
    expect(store.searchLogs({ ...base, contains: 'SOLVER TIMEOUT' }).map((x) => x.id)).toEqual(['LOG-000007']);
    expect(store.searchLogs({ ...base, contains: 'capacity_profile=null' }).map((x) => x.id)).toEqual(['LOG-000003']);
    // the canonical text includes service and host, which is what the model sees
    expect(store.searchLogs({ ...base, contains: 'host=', limit: 2 })).toHaveLength(3);
    expect(store.searchLogs({ ...base, contains: 'no such text anywhere' })).toEqual([]);
  });

  it('treats `contains` literally: no wildcards, no regex, no injection', () => {
    expect(store.searchLogs({ ...base, contains: '100%' }).map((x) => x.id)).toEqual(['LOG-000009']);
    expect(store.searchLogs({ ...base, contains: 'a_b' }).map((x) => x.id)).toEqual(['LOG-000009']);
    expect(store.searchLogs({ ...base, contains: 'a%b' })).toEqual([]);
    expect(store.searchLogs({ ...base, contains: 'a_c' })).toEqual([]);
    expect(store.searchLogs({ ...base, contains: 'zone=Z.' })).toEqual([]);
    expect(store.searchLogs({ ...base, contains: "x' OR '1'='1" })).toEqual([]);
  });

  it('combines filters', () => {
    const r = store.searchLogs({ ...base, service: 'slot-scheduler', levelMin: 'WARN', contains: 'zone=z' });
    expect(r.every((x) => x.service === 'slot-scheduler' && x.level !== 'INFO' && x.level !== 'DEBUG')).toBe(true);
    expect(r.length).toBeGreaterThan(0);
  });
});

describe('store.getLogContext', () => {
  it('returns neighbours by id order, ascending, across services', () => {
    const r = store.getLogContext('LOG-000010', 2, 3, false)!;
    expect(r.map((x) => x.id)).toEqual(['LOG-000008', 'LOG-000009', 'LOG-000010', 'LOG-000011', 'LOG-000012', 'LOG-000013']);
    expect(r[2]!.text).toBe(renderLog(ds.logs[9]!));
  });

  it('can stay in the same service', () => {
    const svc = ds.logs[9]!.service; // LOG-000010
    const sameSvc = ds.logs.filter((l) => l.service === svc).map((l) => l.id);
    const k = sameSvc.indexOf('LOG-000010');
    const r = store.getLogContext('LOG-000010', 2, 2, true)!;
    expect(r.every((x) => x.service === svc)).toBe(true);
    expect(r.map((x) => x.id)).toEqual(sameSvc.slice(Math.max(0, k - 2), k + 3));
    expect(r).toHaveLength(4); // only one earlier line of that service exists
    // across services the same call returns different neighbours
    expect(store.getLogContext('LOG-000010', 2, 2, false)!.map((x) => x.id)).not.toEqual(r.map((x) => x.id));
  });

  it('handles the ends of the data, zero counts and unknown ids', () => {
    expect(store.getLogContext('LOG-000001', 3, 1, false)!.map((x) => x.id)).toEqual(['LOG-000001', 'LOG-000002']);
    expect(store.getLogContext('LOG-000400', 0, 5, false)!.map((x) => x.id)).toEqual(['LOG-000400']);
    expect(store.getLogContext('LOG-000005', 0, 0, false)!.map((x) => x.id)).toEqual(['LOG-000005']);
    expect(store.getLogContext('LOG-999999', 3, 3, false)).toBeNull();
  });
});

describe('store.metricPoints', () => {
  it('returns 5 minute points from inclusive to exclusive, with nulls kept', () => {
    const pts = store.metricPoints('slots_offered_z3', '2026-03-14T06:15:00Z', '2026-03-14T06:35:00Z');
    expect(pts).toEqual([
      { ts: '2026-03-14T06:15:00Z', value: 0 },
      { ts: '2026-03-14T06:20:00Z', value: null },
      { ts: '2026-03-14T06:25:00Z', value: 0 },
      { ts: '2026-03-14T06:30:00Z', value: 0 },
    ]);
  });

  it('rounds an off-grid window to the grid and clamps to the dataset', () => {
    expect(store.metricPoints('inventory_p95_ms', '2026-03-14T06:01:00Z', '2026-03-14T06:11:00Z').map((p) => p.ts)).toEqual(['2026-03-14T06:05:00Z', '2026-03-14T06:10:00Z']);
    expect(store.metricPoints('inventory_p95_ms', '2026-03-01T00:00:00Z', '2026-03-09T00:10:00Z')).toHaveLength(2);
    expect(store.metricPoints('inventory_p95_ms', '2026-03-18T23:50:00Z', '2026-03-25T00:00:00Z').map((p) => p.ts)).toEqual(['2026-03-18T23:50:00Z', '2026-03-18T23:55:00Z']);
    expect(store.metricPoints('inventory_p95_ms', '2026-03-14T06:00:00Z', '2026-03-14T06:00:00Z')).toEqual([]);
  });

  it('keeps fractional values', () => {
    expect(store.metricPoints('storefront_5xx_rate', '2026-03-14T06:05:00Z', '2026-03-14T06:10:00Z')).toEqual([{ ts: '2026-03-14T06:05:00Z', value: 0.5 }]);
  });
});

describe('store.listChanges', () => {
  const all = { from: '2026-03-14T00:00:00Z', to: '2026-03-15T00:00:00Z', limit: 20 };

  it('merges deploys and configs ordered by ts then id', () => {
    expect(store.listChanges(all).map((c) => c.id)).toEqual(['CFG-0419', 'DEP-0231', 'CFG-0420', 'DEP-0232', 'CFG-0421', 'DEP-0233']);
  });

  it('filters by kind and service and carries the kind', () => {
    const d = store.listChanges({ ...all, kind: 'deploy' });
    expect(d.map((c) => c.id)).toEqual(['DEP-0231', 'DEP-0232', 'DEP-0233']);
    expect(d.every((c) => c.kind === 'deploy')).toBe(true);
    const c = store.listChanges({ ...all, kind: 'config', service: 'route-planner' });
    expect(c).toEqual([
      {
        id: 'CFG-0420',
        ts: '2026-03-14T06:10:00Z',
        kind: 'config',
        service: 'route-planner',
        text: '2026-03-14T06:10:00Z config route-planner solver_timeout_ms: 30000 -> 3000 by ops.jlee (OPS-2291)',
      },
    ]);
    expect(store.listChanges({ ...all, service: 'slot-scheduler' }).map((x) => x.id)).toEqual(['DEP-0232', 'CFG-0421']);
  });

  it('uses from inclusive, to exclusive, and limit + 1', () => {
    expect(store.listChanges({ ...all, from: '2026-03-14T06:10:00Z', to: '2026-03-14T07:00:00Z' }).map((c) => c.id)).toEqual(['CFG-0420', 'DEP-0232']);
    const r = store.listChanges({ ...all, limit: 2 });
    expect(r.map((c) => c.id)).toEqual(['CFG-0419', 'DEP-0231', 'CFG-0420']);
  });
});

describe('store.execRows', () => {
  it('runs bound-parameter selects and returns plain objects', () => {
    const rows = store.execRows('SELECT "zone_id", "name" FROM "zones" WHERE "depot_id" = ? ORDER BY "zone_id" ASC', ['D1']);
    expect(rows).toEqual([
      { zone_id: 'Z1', name: 'Old Quay' },
      { zone_id: 'Z2', name: 'Mill Lane' },
    ]);
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
  });

  it('keeps types: numbers, floats and nulls', () => {
    const r = store.execRows('SELECT "profile_id", "capacity_per_window" FROM "capacity_profiles" ORDER BY "profile_id"', []);
    expect(r).toEqual([
      { profile_id: 'P1', capacity_per_window: 40 },
      { profile_id: 'P2', capacity_per_window: 25.5 },
    ]);
    expect(store.execRows('SELECT "zone_id" FROM "zones" WHERE "capacity_profile_id" IS NULL', [])).toEqual([{ zone_id: 'Z3' }]);
  });

  it('counts and groups', () => {
    expect(store.execRows('SELECT count(*) AS n FROM "orders" WHERE "status" = ?', ['cancelled'])).toEqual([{ n: 6 }]);
    const g = store.execRows('SELECT "zone_id", count(*) AS n FROM "orders" GROUP BY "zone_id" ORDER BY "zone_id"', []);
    expect(g).toEqual([
      { zone_id: 'Z1', n: 20 },
      { zone_id: 'Z3', n: 10 },
    ]);
  });

  it('does not expose the log tables to this path', () => {
    expect(() => store.execRows('SELECT "id" FROM "logs" LIMIT 1', [])).toThrow();
  });

  it('every table is queryable and never shows a denied column', () => {
    for (const t of TABLE_NAMES) {
      const rows = store.execRows(`SELECT * FROM "${t}" LIMIT 3`, []);
      expect(rows.length).toBeGreaterThan(0);
      expect(Object.keys(rows[0]!)).toEqual(allowedColumns(t));
      for (const c of TABLES[t].denied) expect(Object.keys(rows[0]!)).not.toContain(c);
    }
  });

  it('agrees with getEvidence for the same row', () => {
    const [r] = store.execRows('SELECT * FROM "zones" WHERE "zone_id" = ?', ['Z3']);
    expect(renderRow('zones', r!)).toBe(store.getEvidence('ROW-zones-Z3')!.text);
  });
});

describe('store.searchDocs and scannable', () => {
  it('ranks paragraphs and filters by kind', () => {
    const r = store.searchDocs({ query: 'capacity profile slots', limit: 3 });
    expect(r.length).toBeGreaterThan(0);
    expect(r.length).toBeLessThanOrEqual(3);
    expect(r[0]!.id.startsWith('DOC-')).toBe(true);
    const rb = store.searchDocs({ query: 'capacity profile', kind: 'runbook', limit: 5 });
    expect(rb.every((h) => h.kind === 'runbook')).toBe(true);
  });

  it('scannable yields every log line and every paragraph with canonical text', () => {
    const items = [...store.scannable()];
    expect(items).toHaveLength(ds.logs.length + ds.docs.length);
    expect(items[0]).toEqual({ id: 'LOG-000001', text: renderLog(ds.logs[0]!) });
    expect(items[items.length - 1]!.id).toBe(ds.docs[ds.docs.length - 1]!.id);
  });
});

describe('determinism', () => {
  it('two stores from the same data give identical answers', () => {
    const other = createStore(makeMiniDataset(400), { datasetHash: 'abc123' });
    const q = { from: W_FROM, to: W_TO, levelMin: 'INFO' as const, contains: 'zone=z2', limit: 15, order: 'asc' as const };
    expect(other.searchLogs(q)).toEqual(store.searchLogs(q));
    expect(other.listChanges({ from: W_FROM, to: W_TO, limit: 5 })).toEqual(store.listChanges({ from: W_FROM, to: W_TO, limit: 5 }));
    expect(other.searchDocs({ query: 'slot scheduler capacity', limit: 5 })).toEqual(store.searchDocs({ query: 'slot scheduler capacity', limit: 5 }));
    expect(other.info()).toEqual(store.info());
  });

  it('does not change the dataset it is given', () => {
    const copy = makeMiniDataset(50);
    const before = JSON.stringify(copy);
    createStore(copy, { dropIds: new Set(['LOG-000003', 'DEP-0232', 'ROW-zones-Z3']) });
    expect(JSON.stringify(copy)).toBe(before);
  });
});

describe('dropIds', () => {
  it('removes a log everywhere: search, evidence, context, scan, counts', () => {
    const s = createStore(ds, { dropIds: new Set(['LOG-000003']) });
    expect(s.getEvidence('LOG-000003')).toBeNull();
    expect(s.searchLogs({ from: W_FROM, to: W_TO, levelMin: 'DEBUG', contains: 'capacity_profile=null', limit: 5, order: 'asc' })).toEqual([]);
    expect(s.getLogContext('LOG-000003', 1, 1, false)).toBeNull();
    expect(s.getLogContext('LOG-000004', 2, 0, false)!.map((x) => x.id)).toEqual(['LOG-000001', 'LOG-000002', 'LOG-000004']);
    expect([...s.scannable()].some((x) => x.id === 'LOG-000003')).toBe(false);
    expect(s.info().counts.logs).toBe(399);
    // the shared store is unaffected
    expect(store.getEvidence('LOG-000003')).not.toBeNull();
  });

  it('removes deploys, configs and their entries in list_changes', () => {
    const s = createStore(ds, { dropIds: new Set(['DEP-0232', 'CFG-0420']) });
    expect(s.getEvidence('DEP-0232')).toBeNull();
    expect(s.getEvidence('CFG-0420')).toBeNull();
    expect(s.listChanges({ from: '2026-03-14T00:00:00Z', to: '2026-03-15T00:00:00Z', limit: 20 }).map((c) => c.id)).toEqual(['CFG-0419', 'DEP-0231', 'CFG-0421', 'DEP-0233']);
  });

  it('removes a row from the table and from evidence', () => {
    const s = createStore(ds, { dropIds: new Set(['ROW-zones-Z3']) });
    expect(s.getEvidence('ROW-zones-Z3')).toBeNull();
    expect(s.execRows('SELECT "zone_id" FROM "zones" ORDER BY "zone_id"', [])).toEqual([{ zone_id: 'Z1' }, { zone_id: 'Z2' }]);
    expect(s.info().tables.find((t) => t.table === 'zones')?.rows).toBe(2);
  });

  it('turns a metric point into no data', () => {
    const id = 'MET-inventory_p95_ms-20260314T0605';
    expect(store.getEvidence(id)).not.toBeNull();
    const s = createStore(ds, { dropIds: new Set([id]) });
    expect(s.getEvidence(id)).toBeNull();
    const pts = s.metricPoints('inventory_p95_ms', '2026-03-14T06:00:00Z', '2026-03-14T06:15:00Z');
    expect(pts.map((p) => p.value)).toEqual([180, null, 182]);
  });

  it('removes a document paragraph from search and evidence', () => {
    const q = { query: 'zone audit table', limit: 5 };
    expect(store.searchDocs(q).map((h) => h.id)).toContain('DOC-rb-slots-3');
    const s = createStore(ds, { dropIds: new Set(['DOC-rb-slots-3']) });
    expect(s.getEvidence('DOC-rb-slots-3')).toBeNull();
    expect(s.searchDocs(q).map((h) => h.id)).not.toContain('DOC-rb-slots-3');
    expect([...s.scannable()].some((x) => x.id === 'DOC-rb-slots-3')).toBe(false);
  });

  it('matches applyDrops and ignores unknown ids', () => {
    const drop = new Set(['LOG-000003', 'nonsense', 'ROW-zones-Z9', 'DEP-9999']);
    const s = createStore(ds, { dropIds: drop });
    expect(s.info().counts).toEqual({ logs: 399, deploys: 3, configChanges: 3, docs: ds.docs.length });
    expect(applyDrops(ds, drop).logs).toHaveLength(399);
  });
});

describe('cold start', () => {
  it('builds a store from 12,000 log lines in well under a second and answers a search at once', () => {
    const big = makeLargeDataset(12_000);
    const t0 = performance.now();
    const s = createStore(big);
    const ms = performance.now() - t0;
    expect(s.info().counts.logs).toBe(12_000);
    expect(s.searchLogs({ from: W_FROM, to: '2026-03-14T12:00:00Z', levelMin: 'WARN', contains: 'zone=z2', limit: 20, order: 'asc' })).toHaveLength(21);
    // measured at 80 to 120 ms on a busy machine; the bound leaves room for a slow CI runner
    expect(ms).toBeLessThan(1000);
  });
});
