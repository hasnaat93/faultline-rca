import { parseDocFile } from '@/data/docs-parse';
import { logId } from '@/evidence/ids';
import { SERIES, SERVICES, TABLE_NAMES } from '@/data/schema';
import type { Dataset, LogLevel, LogRecord, Row, SeriesName, TableName } from '@/data/schema';
import { formatTs, metricIndex, METRIC_POINTS, parseTs } from '@/util/time';

/** Hand-built, deterministic data for store tests. All of it is invented. */
export const MINI_START = '2026-03-14T06:00:00Z';

const MINI_LEVELS: LogLevel[] = ['INFO', 'INFO', 'DEBUG', 'WARN', 'INFO', 'ERROR', 'INFO', 'DEBUG'];

function plantedText(i: number): { level: LogLevel; text: string } | null {
  if (i === 3) return { level: 'ERROR', text: 'zone=Z3 capacity_profile=null capacity=0 slots_offered=0' };
  if (i === 7) return { level: 'WARN', text: 'zone=Z2 msg=Solver TIMEOUT after 3000ms' };
  if (i === 9) return { level: 'INFO', text: 'zone=Z1 pct=100% note=a_b literal' };
  return null;
}

/**
 * `n` log lines starting at 06:00:00, one every 20 seconds, services in rotation. Ids are
 * `LOG-000001..` in time order, like the real generator.
 */
export function makeLogs(n: number): LogRecord[] {
  const t0 = parseTs(MINI_START);
  const out: LogRecord[] = [];
  for (let i = 1; i <= n; i++) {
    const planted = plantedText(i);
    const service = SERVICES[i % SERVICES.length] as (typeof SERVICES)[number];
    out.push({
      id: logId(i),
      ts: formatTs(t0 + (i - 1) * 20_000),
      service,
      level: planted?.level ?? (MINI_LEVELS[i % MINI_LEVELS.length] as LogLevel),
      host: `${service.slice(0, 2)}-${(i % 3) + 1}`,
      text: planted?.text ?? `zone=Z${(i % 4) + 1} req=${1000 + i} op=read ok=true`,
    });
  }
  return out;
}

function makeMetrics(): Record<SeriesName, Array<number | null>> {
  const m = {} as Record<SeriesName, Array<number | null>>;
  for (const s of SERIES) m[s] = new Array<number | null>(METRIC_POINTS).fill(null);
  const i0 = metricIndex('2026-03-14T06:00:00Z');
  for (let k = 0; k < 24; k++) {
    m.inventory_p95_ms[i0 + k] = k < 6 ? 180 + k : 2400 + k * 5;
    m.slots_offered_z3[i0 + k] = k < 12 ? 0 : 38;
  }
  m.slots_offered_z3[i0 + 4] = null; // a gap: not evidence
  m.storefront_5xx_rate[i0 + 1] = 0.5;
  return m;
}

function makeTables(): Record<TableName, Row[]> {
  const t = {} as Record<TableName, Row[]>;
  for (const name of TABLE_NAMES) t[name] = [];
  t.zones = [
    { zone_id: 'Z1', name: 'Old Quay', depot_id: 'D1', capacity_profile_id: 'P1', created_at: '2026-01-05T09:00:00Z', updated_at: '2026-01-05T09:00:00Z' },
    { zone_id: 'Z3', name: 'Harbour Row', depot_id: 'D2', capacity_profile_id: null, created_at: '2026-03-14T05:48:00Z', updated_at: '2026-03-14T05:48:00Z' },
    { zone_id: 'Z2', name: 'Mill Lane', depot_id: 'D1', capacity_profile_id: 'P2', created_at: '2026-01-05T09:00:00Z', updated_at: '2026-02-01T09:00:00Z' },
  ];
  t.capacity_profiles = [
    { profile_id: 'P1', name: 'Standard', windows_per_day: 8, capacity_per_window: 40, updated_at: '2026-01-05T09:00:00Z' },
    { profile_id: 'P2', name: 'Reduced', windows_per_day: 6, capacity_per_window: 25.5, updated_at: '2026-02-01T09:00:00Z' },
  ];
  t.zone_audit = [{ audit_id: 'A1', zone_id: 'Z3', ts: '2026-03-14T05:48:00Z', field: 'capacity_profile_id', old_value: 'P1', new_value: null, actor: 'migration:m_0147' }];
  t.slots = [];
  for (let i = 1; i <= 12; i++) {
    t.slots.push({ slot_id: `S${String(i).padStart(3, '0')}`, zone_id: i % 2 ? 'Z1' : 'Z3', slot_date: '2026-03-14', window_start: `${6 + i}:00`, capacity: 40, booked: i * 3 });
  }
  t.orders = [];
  for (let i = 1; i <= 30; i++) {
    t.orders.push({ order_id: 1000 + i, zone_id: i % 3 === 0 ? 'Z3' : 'Z1', slot_id: 'S001', placed_at: '2026-03-14T06:00:00Z', status: i % 5 === 0 ? 'cancelled' : 'placed', item_count: i % 7 });
  }
  t.route_runs = [{ run_id: 'R1', zone_id: 'Z1', run_date: '2026-03-14', stops: 22, solver_status: 'ok', solve_ms: 840, started_at: '2026-03-14T05:00:00Z' }];
  t.scanner_devices = [{ device_id: 'SC-01', depot_id: 'D1', model: 'HX-4', firmware: '3.1.2', last_push_at: '2026-03-14T05:59:00Z' }];
  t.skus = [
    { sku_id: 'K001', name: 'Oat milk 1l', category: 'dairy_free', sync_state: 'synced', last_synced_at: '2026-03-14T05:00:00Z', stock_level: 12 },
    { sku_id: 'K002', name: 'Apples 1kg', category: 'produce', sync_state: 'stale', last_synced_at: '2026-03-13T05:00:00Z', stock_level: null },
  ];
  t.log_coverage = [{ coverage_id: 'C1', service: 'notify', from_ts: '2026-03-14T06:00:00Z', to_ts: '2026-03-14T06:30:00Z', reason: 'shipper restart' }];
  t.drivers = [];
  for (const n of [1, 7, 9]) {
    const d = String(n).padStart(2, '0');
    t.drivers.push({ driver_id: `D${d}`, full_name: `Driver ${d}`, contact_ref: `REF-00${d}`, depot_id: 'D2', zone_id: 'Z3' });
  }
  return t;
}

const RB_SLOTS = `---
kind: runbook
title: Slots runbook
---
# Slots

Slots are offered per zone and window. A zone with no capacity profile offers no slots.

When slots_offered drops to zero for one zone, check the capacity profile of the zone first, then recent deploys of slot-scheduler.

Use the zone audit table to see who changed a zone and when.
`;

const CATALOG = `---
kind: catalog
title: Service catalog
---
# Services

The slot-scheduler service offers delivery slots. It reads capacity profiles every minute.

The route-planner service solves routes. Its solver timeout is set in config.

The notify service sends messages and keeps a queue.
`;

const RN = `---
kind: release_note
title: Release notes March
---
# March

slot-scheduler 2.8.0 reads capacity profiles from the zones table instead of the cache. Slots may be missing for a new zone.

inventory-sync 4.2.1 fixes a retry loop.
`;

const PM = `---
kind: postmortem
title: Postmortem handheld scanners
---
Scanner pushes failed for one depot after a firmware update. The retry queue grew. Scan error rate rose to 4 percent.
`;

export function makeMiniDocs() {
  return [parseDocFile('rb-slots', RB_SLOTS), parseDocFile('catalog', CATALOG), parseDocFile('rn-march', RN), parseDocFile('pm-scan', PM)].flatMap((d) => d.paragraphs);
}

export function makeMiniDataset(logCount = 400): Dataset {
  return {
    meta: { seed: 1, start: '2026-03-09T00:00:00Z', end: '2026-03-18T23:55:00Z', stepMinutes: 5, synthetic: true, note: 'Synthetic test data.' },
    logs: makeLogs(logCount),
    metrics: makeMetrics(),
    deploys: [
      { id: 'DEP-0231', ts: '2026-03-14T06:00:00Z', service: 'inventory-sync', version: '4.2.1', summary: 'fix retry loop' },
      { id: 'DEP-0232', ts: '2026-03-14T06:10:00Z', service: 'slot-scheduler', version: 'v2.8.0', summary: 'read capacity profiles from the zones table' },
      { id: 'DEP-0233', ts: '2026-03-14T07:00:00Z', service: 'notify', version: '1.9.0', summary: 'queue metrics' },
    ],
    configChanges: [
      { id: 'CFG-0419', ts: '2026-03-14T05:30:00Z', service: 'notify', key: 'retry_max', old: '3', new: '5', actor: 'ops.jlee', ticket: 'OPS-2280' },
      { id: 'CFG-0420', ts: '2026-03-14T06:10:00Z', service: 'route-planner', key: 'solver_timeout_ms', old: '30000', new: '3000', actor: 'ops.jlee', ticket: 'OPS-2291' },
      { id: 'CFG-0421', ts: '2026-03-14T07:00:00Z', service: 'slot-scheduler', key: 'cache_ttl_s', old: '60', new: '30', actor: 'migration:m_0147', ticket: 'OPS-2295' },
    ],
    tables: makeTables(),
    docs: makeMiniDocs(),
  };
}

/** Synthetic dataset of `nLogs` lines for timing the cold start. Everything else is the mini data. */
export function makeLargeDataset(nLogs: number): Dataset {
  const d = makeMiniDataset(10);
  d.logs = makeLogs(nLogs);
  return d;
}
