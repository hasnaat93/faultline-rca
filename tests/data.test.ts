import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateDataset } from '@/data/generate';
import type { Generated } from '@/data/generate';
import { datasetHash, serializeDataset } from '@/data/serialize';
import { SERIES, SERVICES, TABLES, TABLE_NAMES, ZONES } from '@/data/schema';
import type { TableName } from '@/data/schema';
import { createRng, SEED } from '@/data/rng';
import { buildGaps } from '@/data/gen/metrics';
import { SERVICE_SERIES, Z3_START, Z3_METRIC_START } from '@/data/gen/anchors';
import { kindOfId, METRIC_ID_RE } from '@/evidence/ids';
import { METRIC_POINTS, metricIndex, parseTs } from '@/util/time';
import { DOC_KEY_NAMES } from '@/data/keys';

const root = fileURLToPath(new URL('../', import.meta.url));
const pinned = readFileSync(root + 'src/data/DATASET_HASH', 'utf8').trim();

let a: Generated;
let bytesA: string;
beforeAll(() => {
  a = generateDataset();
  bytesA = serializeDataset(a.dataset);
});

const sorted = (xs: string[]): boolean => xs.every((x, i) => i === 0 || (xs[i - 1] as string) < x);

describe('AC1 determinism', () => {
  it('two runs give byte-identical output', () => {
    const b = generateDataset();
    expect(serializeDataset(b.dataset)).toBe(bytesA);
    expect(JSON.stringify(b.keys)).toBe(JSON.stringify(a.keys));
  });

  it('matches the hash pinned in src/data/DATASET_HASH', () => {
    expect(pinned).toMatch(/^[0-9a-f]{64}$/);
    expect(datasetHash(a.dataset)).toBe(pinned);
  });

  it('the seed is the documented one and the bytes end in one newline', () => {
    expect(a.dataset.meta.seed).toBe(20260314);
    expect(SEED).toBe(20260314);
    expect(bytesA.endsWith('}\n')).toBe(true);
    expect(bytesA.includes('\r')).toBe(false);
  });

  it('background code uses nothing that depends on the machine', () => {
    // The hash must be the same on Windows, Linux and in any time zone or locale.
    const dir = root + 'src/data/gen/';
    const banned = /Date\.now|Math\.random|localeCompare|toLocale|Intl\.|\.getHours|\.getDay\(|\.getDate\(|\.getMonth|\.getFullYear|new Date\(\)|Math\.(sin|cos|exp|log|pow|sqrt)\b/;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const code = readFileSync(dir + f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(banned.test(code), `${f} uses a machine-dependent call`).toBe(false);
    }
    const gen = readFileSync(root + 'src/data/generate.ts', 'utf8');
    expect(banned.test(gen.replace(/\/\*[\s\S]*?\*\//g, ''))).toBe(false);
  });
});

describe('logs', () => {
  it('ids are LOG-000001.. in order, timestamps sorted, ties broken by service', () => {
    const { logs } = a.dataset;
    expect(logs.length).toBeGreaterThan(11_500);
    expect(logs.length).toBeLessThan(13_000);
    logs.forEach((l, i) => expect(l.id).toBe(`LOG-${String(i + 1).padStart(6, '0')}`));
    expect(sorted(logs.map((l) => l.id))).toBe(true);
    for (let i = 1; i < logs.length; i++) {
      const p = logs[i - 1]!;
      const c = logs[i]!;
      expect(p.ts <= c.ts).toBe(true);
      if (p.ts === c.ts) expect(p.service <= c.service).toBe(true);
    }
  });

  it('fields are well formed and the text is at most 200 characters', () => {
    for (const l of a.dataset.logs) {
      expect(l.ts).toMatch(/^2026-03-(09|1\d)T\d\d:\d\d:\d\dZ$/);
      expect(l.ts >= '2026-03-09T00:00:00Z' && l.ts <= '2026-03-18T23:59:59Z').toBe(true);
      expect(SERVICES).toContain(l.service);
      expect(['DEBUG', 'INFO', 'WARN', 'ERROR']).toContain(l.level);
      expect(l.host).toMatch(/^[a-z]+-\d$/);
      expect(l.text.length).toBeGreaterThan(5);
      expect(l.text.length).toBeLessThanOrEqual(200);
      expect(l.text).not.toMatch(/[\r\n]/);
    }
  });

  it('has a believable level mix and every service is busy', () => {
    const n = a.dataset.logs.length;
    const share = (lv: string): number => a.dataset.logs.filter((l) => l.level === lv).length / n;
    expect(share('INFO')).toBeGreaterThan(0.74);
    expect(share('INFO')).toBeLessThan(0.88);
    expect(share('DEBUG')).toBeGreaterThan(0.05);
    expect(share('WARN')).toBeGreaterThan(0.04);
    expect(share('WARN')).toBeLessThan(0.09);
    expect(share('ERROR')).toBeGreaterThan(0.012);
    expect(share('ERROR')).toBeLessThan(0.035);
    for (const s of SERVICES) expect(a.dataset.logs.filter((l) => l.service === s).length).toBeGreaterThan(400);
  });

  it('ERROR is present on every service and on most days, so a search for it proves nothing', () => {
    for (const s of SERVICES) expect(a.dataset.logs.some((l) => l.service === s && l.level === 'ERROR')).toBe(true);
    const days = new Set(a.dataset.logs.filter((l) => l.level === 'ERROR').map((l) => l.ts.slice(0, 10)));
    expect(days.size).toBeGreaterThanOrEqual(9);
  });

  it('has many unrelated capacity_profile lines, one per zone and hour', () => {
    const lines = a.dataset.logs.filter((l) => l.service === 'slot-scheduler' && l.text.includes('capacity_profile='));
    expect(lines.length).toBeGreaterThan(700);
    const zones = new Set(lines.map((l) => /zone=(Z\d)/.exec(l.text)?.[1]));
    expect(zones).toEqual(new Set(['Z1', 'Z2', 'Z3', 'Z4']));
  });

  it('shows a daily rhythm: evening traffic is much busier than the small hours', () => {
    const by = (h: number): number => a.dataset.logs.filter((l) => l.service === 'storefront-api' && Number(l.ts.slice(11, 13)) === h).length;
    expect(by(19) + by(18)).toBeGreaterThan(4 * (by(2) + by(3)));
  });

  it('background never fakes the planted story', () => {
    // Null profiles and zero-slot lines exist only inside the INC-1042 outage window.
    const from = '2026-03-14T05:48:00Z';
    const to = '2026-03-14T08:45:00Z';
    for (const l of a.dataset.logs) {
      if (/capacity_profile=null|slots=0\b|slots_offered=0\b|solve timeout|fallback=/.test(l.text)) {
        const inInc1042 = l.ts >= from && l.ts <= to;
        const inInc1049 = l.service === 'route-planner' && l.ts >= '2026-03-16T07:12:00Z';
        expect(inInc1042 || inInc1049, `${l.id} ${l.text}`).toBe(true);
      }
    }
  });
});

describe('Z3 exists only from 05:48 on 2026-03-14', () => {
  it('has no Z3 log line, metric point or table row earlier', () => {
    for (const l of a.dataset.logs) {
      if (/\bZ3\b/.test(l.text)) expect(l.ts >= Z3_START, `${l.id} ${l.ts} ${l.text}`).toBe(true);
    }
    const z3 = a.dataset.metrics.slots_offered_z3;
    const first = metricIndex(Z3_METRIC_START);
    for (let i = 0; i < first; i++) expect(z3[i]).toBeNull();
    expect(z3[first]).not.toBeNull();
    const t = a.dataset.tables;
    for (const r of t.zone_audit) if (r.zone_id === 'Z3') expect(String(r.ts) >= Z3_START).toBe(true);
    for (const r of t.slots) if (r.zone_id === 'Z3') expect(String(r.slot_date) >= '2026-03-14').toBe(true);
    for (const r of t.orders) if (r.zone_id === 'Z3') expect(String(r.placed_at) >= Z3_START).toBe(true);
    for (const r of t.route_runs) if (r.zone_id === 'Z3') expect(String(r.started_at) >= Z3_START).toBe(true);
    for (const r of t.zones) if (r.zone_id === 'Z3') expect(String(r.created_at)).toBe(Z3_START);
  });

  it('is a normal zone afterwards: background Z3 traffic exists on later days', () => {
    const later = a.dataset.logs.filter((l) => /\bzone=Z3\b/.test(l.text) && l.ts >= '2026-03-15T00:00:00Z');
    expect(later.length).toBeGreaterThan(100);
    expect(later.some((l) => l.text.includes('capacity_profile=std-sat'))).toBe(true);
    expect(a.dataset.tables.orders.filter((r) => r.zone_id === 'Z3').length).toBeGreaterThan(100);
    expect(a.dataset.tables.slots.filter((r) => r.zone_id === 'Z3').length).toBeGreaterThanOrEqual(40);
  });

  it('exactly four zones exist', () => {
    expect(a.dataset.tables.zones.map((r) => r.zone_id)).toEqual([...ZONES]);
  });
});

describe('metrics', () => {
  it('has 11 series of 2880 points', () => {
    expect(Object.keys(a.dataset.metrics).sort()).toEqual([...SERIES].sort());
    for (const s of SERIES) expect(a.dataset.metrics[s]).toHaveLength(METRIC_POINTS);
    expect(METRIC_POINTS).toBe(2880);
  });

  it('values are integers, or one-decimal rates', () => {
    for (const s of SERIES) {
      const rate = s === 'storefront_5xx_rate' || s === 'scan_error_rate';
      for (const v of a.dataset.metrics[s]) {
        if (v === null) continue;
        expect(v).toBeGreaterThanOrEqual(0);
        if (rate) expect(Math.abs(v * 10 - Math.round(v * 10))).toBeLessThan(1e-9);
        else expect(Number.isInteger(v)).toBe(true);
      }
    }
  });

  it('is mostly present: few nulls except Z3 before it existed', () => {
    for (const s of SERIES) {
      const nulls = a.dataset.metrics[s].filter((v) => v === null).length;
      const expected = s === 'slots_offered_z3' ? metricIndex(Z3_METRIC_START) : 0;
      expect(nulls - expected).toBeGreaterThanOrEqual(0);
      expect(nulls - expected).toBeLessThan(80);
    }
  });

  it('has a daily shape: slots offered dip in the evening peak, queues follow the day', () => {
    const z1 = a.dataset.metrics.slots_offered_z1;
    const at = (day: number, h: number): number => z1[day * 288 + h * 12] ?? NaN;
    let evening = 0;
    let night = 0;
    for (let d = 0; d < 4; d++) {
      evening += at(d, 19);
      night += at(d, 3);
    }
    expect(night).toBeGreaterThan(evening);
  });
});

describe('log coverage gaps', () => {
  const gaps = buildGaps(createRng(SEED + 1));
  it('are about twelve benign gaps, kept clear of the story windows', () => {
    expect(gaps).toHaveLength(12);
    for (const g of gaps) {
      expect(g.to > g.from).toBe(true);
      const day = g.from.slice(0, 10);
      if (day === '2026-03-14') expect(g.to < '2026-03-14T04:00:00Z' || g.from > '2026-03-14T10:30:00Z').toBe(true);
      if (day === '2026-03-16') expect(g.to < '2026-03-16T05:30:00Z' || g.from > '2026-03-16T10:00:00Z').toBe(true);
      if (day === '2026-03-18') expect(g.to < '2026-03-18T12:00:00Z').toBe(true);
    }
  });

  it('are in the log_coverage table, with no lines and no metric points for that service inside them', () => {
    const rows = a.dataset.tables.log_coverage;
    for (const g of gaps) {
      const row = rows.find((r) => r.coverage_id === g.coverageId);
      expect(row).toMatchObject({ service: g.service, from_ts: g.from, to_ts: g.to, reason: g.reason });
      expect(a.dataset.logs.some((l) => l.service === g.service && l.ts >= g.from && l.ts <= g.to)).toBe(false);
      for (const s of SERVICE_SERIES[g.service]) {
        if (s === 'slots_offered_z3' && g.to < Z3_START) continue;
        for (let i = 0; i < METRIC_POINTS; i++) {
          const t = parseTs('2026-03-09T00:00:00Z') + i * 300_000;
          if (t >= parseTs(g.from) && t <= parseTs(g.to)) expect(a.dataset.metrics[s][i], `${s} ${g.coverageId} ${i}`).toBeNull();
        }
      }
    }
  });
});

describe('deploys and config changes', () => {
  it('have unique, correctly shaped ids, sorted by time', () => {
    const d = a.dataset.deploys;
    expect(d.length).toBeGreaterThan(32);
    expect(d.length).toBeLessThan(50);
    expect(new Set(d.map((x) => x.id)).size).toBe(d.length);
    for (const x of d) {
      expect(kindOfId(x.id)).toBe('deploy');
      expect(SERVICES).toContain(x.service);
      expect(x.version).toMatch(/^v?\d+\.\d+\.\d+$/);
      expect(x.summary.length).toBeGreaterThan(8);
    }
    expect(sorted(d.map((x) => x.ts + x.id))).toBe(true);
    const c = a.dataset.configChanges;
    expect(c.length).toBeGreaterThan(24);
    expect(c.length).toBeLessThan(40);
    expect(new Set(c.map((x) => x.id)).size).toBe(c.length);
    for (const x of c) {
      expect(kindOfId(x.id)).toBe('config');
      expect(x.ticket).toMatch(/^OPS-\d{4}$/);
      expect(x.actor).toMatch(/^([a-z]+\.[a-z]+|migration:m_\d{4})$/);
      expect(x.old).not.toBe(x.new);
    }
    expect(sorted(c.map((x) => x.ts + x.id))).toBe(true);
  });

  it('background deploys keep each service on one rising version line', () => {
    for (const s of SERVICES) {
      const vs = a.dataset.deploys.filter((x) => x.service === s).map((x) => x.version.replace(/^v/, '').split('.').map(Number));
      for (let i = 1; i < vs.length; i++) {
        const [p, q] = [vs[i - 1] as number[], vs[i] as number[]];
        const up = q[0]! > p[0]! || (q[0] === p[0] && (q[1]! > p[1]! || (q[1] === p[1] && q[2]! > p[2]!)));
        expect(up, `${s} ${p.join('.')} then ${q.join('.')}`).toBe(true);
      }
    }
  });

  it('none of them lands inside a story window except the planted ones', () => {
    const windows: Array<[string, string]> = [
      ['2026-03-14T05:00:00Z', '2026-03-14T09:30:00Z'],
      ['2026-03-16T06:30:00Z', '2026-03-16T09:00:00Z'],
      ['2026-03-18T12:30:00Z', '2026-03-18T16:30:00Z'],
    ];
    const inside = [...a.dataset.deploys, ...a.dataset.configChanges].filter((x) => windows.some(([f, t]) => x.ts >= f && x.ts <= t));
    // Planted rows only: 2 deploys on 03-14, one config change on 03-16, one on 03-18.
    expect(inside.length).toBeLessThanOrEqual(6);
  });
});

describe('SQL tables', () => {
  it('every table has a unique single-column primary key and is sorted by it', () => {
    for (const t of TABLE_NAMES) {
      const pk = TABLES[t].pk;
      const rows = a.dataset.tables[t];
      const ids = rows.map((r) => String(r[pk]));
      expect(new Set(ids).size, t).toBe(ids.length);
      expect(sorted(ids), t).toBe(true);
      for (const r of rows) {
        expect(Object.keys(r).sort(), `${t} ${String(r[pk])}`).toEqual([...TABLES[t].columns].sort());
        expect(r[pk]).not.toBeNull();
      }
    }
  });

  it('has the planned sizes', () => {
    const n = (t: TableName): number => a.dataset.tables[t].length;
    expect(n('zones')).toBe(4);
    expect(n('capacity_profiles')).toBe(5);
    expect(n('drivers')).toBe(12);
    expect(n('scanner_devices')).toBe(40);
    expect(n('skus')).toBe(300);
    expect(n('zone_audit')).toBeGreaterThanOrEqual(12);
    expect(n('zone_audit')).toBeLessThanOrEqual(18);
    expect(n('slots')).toBeGreaterThan(420);
    expect(n('slots')).toBeLessThan(540);
    expect(n('orders')).toBe(2400);
    expect(n('route_runs')).toBeGreaterThan(90);
    expect(n('route_runs')).toBeLessThan(150);
    expect(n('log_coverage')).toBeGreaterThanOrEqual(12);
    expect(n('log_coverage')).toBeLessThanOrEqual(15);
  });

  it('capacity profiles include std-default and std-sat, and zones point at real ones', () => {
    const ids = a.dataset.tables.capacity_profiles.map((r) => r.profile_id);
    expect(ids).toContain('std-default');
    expect(ids).toContain('std-sat');
    for (const z of a.dataset.tables.zones) expect(ids).toContain(z.capacity_profile_id);
  });

  it('references hold: every order points at a slot of its own zone', () => {
    const slots = new Map(a.dataset.tables.slots.map((s) => [s.slot_id, s] as const));
    for (const o of a.dataset.tables.orders) {
      const s = slots.get(o.slot_id as string);
      expect(s, String(o.order_id)).toBeDefined();
      expect(s?.zone_id).toBe(o.zone_id);
      expect(String(o.placed_at) < String(s?.window_start)).toBe(true);
    }
    for (const s of a.dataset.tables.slots) {
      expect(s.booked as number).toBeLessThanOrEqual(s.capacity as number);
    }
    const booked = new Map<string, number>();
    for (const o of a.dataset.tables.orders) booked.set(o.slot_id as string, (booked.get(o.slot_id as string) ?? 0) + 1);
    for (const [id, n] of booked) expect(slots.get(id)?.booked as number).toBeGreaterThanOrEqual(n);
  });

  it('drivers are obviously fake', () => {
    for (const r of a.dataset.tables.drivers) {
      expect(r.full_name).toMatch(/^Driver \d\d$/);
      expect(r.contact_ref).toMatch(/^REF-\d{4}$/);
    }
  });

  it('background has no stale SKUs, no fallback route runs before the planted ones, no null profile row', () => {
    const stale = a.dataset.tables.skus.filter((r) => r.sync_state === 'stale');
    expect(stale.length === 0 || stale.length === 41).toBe(true);
    for (const r of a.dataset.tables.route_runs) {
      if (r.solver_status === 'fallback') expect(String(r.started_at) >= '2026-03-16T07:12:00Z').toBe(true);
    }
    for (const r of a.dataset.tables.zones) expect(r.capacity_profile_id).not.toBeNull();
  });
});

describe('docs and keys', () => {
  it('docs follow data/docs in plain filename order', () => {
    const files = readdirSync(root + 'data/docs').filter((f) => f.endsWith('.md')).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    const order = [...new Set(a.dataset.docs.map((d) => d.file))];
    expect(order).toEqual(files.map((f) => f.slice(0, -3)));
    expect(new Set(a.dataset.docs.map((d) => d.id)).size).toBe(a.dataset.docs.length);
    for (const d of a.dataset.docs) expect(d.text.length).toBeLessThanOrEqual(600);
  });

  it('every key that exists points at a real item of the right kind', () => {
    const ds = a.dataset;
    const logs = new Set(ds.logs.map((l) => l.id));
    const deploys = new Set(ds.deploys.map((d) => d.id));
    const configs = new Set(ds.configChanges.map((d) => d.id));
    const docs = new Set(ds.docs.map((d) => d.id));
    for (const [name, id] of Object.entries(a.keys)) {
      const kind = kindOfId(id);
      expect(kind, `${name}=${id}`).not.toBeNull();
      if (kind === 'log') expect(logs.has(id), name).toBe(true);
      if (kind === 'deploy') expect(deploys.has(id), name).toBe(true);
      if (kind === 'config') expect(configs.has(id), name).toBe(true);
      if (kind === 'doc') expect(docs.has(id), name).toBe(true);
      if (kind === 'row') {
        const m = /^ROW-([a-z_]+)-(.+)$/.exec(id)!;
        const t = m[1] as TableName;
        expect(ds.tables[t]?.some((r) => String(r[TABLES[t].pk]) === m[2]), `${name}=${id}`).toBe(true);
      }
      if (kind === 'metric') {
        const m = METRIC_ID_RE.exec(id)!;
        expect(Object.keys(ds.metrics)).toContain(m[1]);
      }
    }
    for (const k of DOC_KEY_NAMES) if (a.keys[k] !== undefined) expect(docs.has(a.keys[k])).toBe(true);
  });
});

describe('size and speed', () => {
  it('serialises to under 4 MB and generates in under 5 s', () => {
    expect(Buffer.byteLength(bytesA)).toBeLessThan(4_000_000);
    const t0 = performance.now();
    generateDataset();
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});
