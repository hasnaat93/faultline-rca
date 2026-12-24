import type { Rng } from '../rng';
import type { LogLevel, SeriesName, Service, ZoneId } from '../schema';
import { parseTs } from '../../util/time';
import type { Gap, Metrics } from './metrics';
import { metricNear } from './metrics';
import {
  DAY, inStoryWindow, LAST_MS, MINUTE, PROFILES, ROUTE_TIMEOUT_MS_AT, T0, zoneLive, ZONE_PROFILE,
} from './anchors';
import type { RunPlan } from './routes';
import { STOPS } from './routes';
import { bell, isoDate, pad, shape, timeSampler, weighted } from './util';

/** A background line before ids exist. `seq` is the order of generation, the last sort key. */
export interface BgLog {
  ms: number;
  service: Service;
  level: LogLevel;
  host: string;
  text: string;
  seq: number;
}

interface Ctx {
  rng: Rng;
  ms: number;
  host: string;
  metrics: Metrics;
  service: Service;
}
interface Tpl {
  w: number;
  gen: (c: Ctx) => string;
  /** Must not appear in or near a story window. */
  quiet?: boolean;
}
interface ServiceDef {
  service: Service;
  hosts: string[];
  share: number;
  hours: number[];
  pools: Record<LogLevel, Tpl[]>;
}

const HEX = '0123456789abcdef';
const hex = (rng: Rng, n: number): string => {
  let s = '';
  for (let i = 0; i < n; i++) s += HEX[rng.int(0, 15)];
  return s;
};
const sku = (rng: Rng): string => `SKU-${pad(rng.int(1, 300), 4)}`;
const order = (rng: Rng): string => `ORD-${pad(rng.int(1, 2400), 6)}`;
const stop = (rng: Rng): string => `ST-${pad(rng.int(1, 9999), 4)}`;
/** Handheld `HH-17`. Depot of handheld n is D(n % 3 + 1), the same rule the scenario's device table uses. */
const device = (rng: Rng, depot: number): string => {
  const ids: number[] = [];
  for (let n = 1; n <= 40; n++) if ((n % 3) + 1 === depot) ids.push(n);
  return `HH-${pad(ids[rng.int(0, ids.length - 1)] as number, 2)}`;
};
const depotOf = (host: string): number => Number(host.slice(-1));

const ZONE_WEIGHTS: Array<{ w: number; z: ZoneId }> = [
  { w: 32, z: 'Z1' },
  { w: 28, z: 'Z2' },
  { w: 18, z: 'Z3' },
  { w: 22, z: 'Z4' },
];
function zoneFor(c: Ctx): ZoneId {
  const live = ZONE_WEIGHTS.filter((z) => {
    if (!zoneLive(z.z, c.ms)) return false;
    return !(c.service === 'route-planner' && z.z === 'Z2' && c.ms >= ROUTE_TIMEOUT_MS_AT);
  });
  return weighted(c.rng, live).z;
}
const slotsSeries = (z: ZoneId): SeriesName => `slots_offered_${z.toLowerCase()}` as SeriesName;
function windowsOf(z: ZoneId): number {
  return PROFILES[ZONE_PROFILE[z]]!.windows;
}
function slotFor(c: Ctx, z: ZoneId): string {
  let ms = c.ms + c.rng.int(0, 1) * DAY;
  const date = isoDate(ms);
  const first = z === 'Z3' && date < '2026-03-15' ? '2026-03-15' : date;
  const d = first > '2026-03-18' ? '2026-03-18' : first;
  const w = windowsOf(z);
  const startHour = w === 12 ? 8 : 7;
  return `SL-${z}-${d.replace(/-/g, '')}-${pad(startHour + c.rng.int(0, w - 1), 2)}00`;
}
const WORDS = ['milk', 'eggs', 'bread', 'apples', 'rice', 'pasta', 'tomatoes', 'bananas', 'yogurt', 'cheese', 'chicken', 'oats', 'coffee', 'tea', 'butter', 'onions', 'potatoes', 'carrots', 'flour', 'juice'];
const NOTES = [
  'Leave with neighbour at number 12',
  'Ring twice and wait by the gate',
  'Back door, side alley',
  'Please leave in the porch',
  'Fragile bag on top, please carry in',
  'Dog in the garden, call on arrival',
  'Flat 3, buzzer is broken, phone me',
  'Leave behind the green bin',
];

const ms = (c: Ctx, lo: number, hi: number): number => bell(c.rng, lo, hi);

const DEFS: ServiceDef[] = [
  {
    service: 'storefront-api',
    hosts: ['sf-1', 'sf-2', 'sf-3'],
    share: 0.34,
    hours: shape(0.15, 1.0),
    pools: {
      INFO: [
        { w: 6, gen: (c) => { const z = zoneFor(c); return `GET /slots zone=${z} status=200 slots=${metricNear(c.metrics, slotsSeries(z), c.ms, windowsOf(z) - 2)} ms=${ms(c, 18, 140)}`; } },
        { w: 4, gen: (c) => `GET /basket status=200 items=${ms(c, 1, 40)} ms=${ms(c, 8, 90)}` },
        { w: 3, gen: (c) => `POST /basket/items status=200 sku=${sku(c.rng)} qty=${c.rng.int(1, 4)} ms=${ms(c, 10, 80)}` },
        { w: 3, gen: (c) => `GET /catalog/search status=200 q=${c.rng.pick(WORDS)} results=${c.rng.int(1, 60)} ms=${ms(c, 20, 160)}` },
        { w: 2, gen: (c) => { const z = zoneFor(c); return `POST /slots/hold status=200 zone=${z} slot=${slotFor(c, z)} ms=${ms(c, 15, 90)}`; } },
        { w: 1, gen: (c) => `POST /checkout/start status=200 basket=BK-${hex(c.rng, 6)} ms=${ms(c, 30, 160)}` },
      ],
      DEBUG: [
        { w: 3, gen: (c) => `cache hit key=slots:${zoneFor(c)} ttl_s=${c.rng.pick([15, 30, 60])}` },
        { w: 2, gen: (c) => `session refreshed sid=s_${hex(c.rng, 6)}` },
        { w: 2, gen: (c) => `cache miss key=catalog:${c.rng.pick(WORDS)}` },
      ],
      WARN: [
        { w: 3, gen: (c) => { const z = zoneFor(c); return `GET /slots zone=${z} status=200 slots=${metricNear(c.metrics, slotsSeries(z), c.ms, windowsOf(z) - 2)} ms=${ms(c, 900, 1600)} slow=true`; } },
        { w: 2, gen: (c) => `catalogue lookup slow sku=${sku(c.rng)} ms=${ms(c, 700, 1400)}` },
        { w: 2, gen: (c) => `rate limited client=c_${hex(c.rng, 4)} path=/catalog/search` },
        { w: 2, gen: (c) => `retry upstream=slot-scheduler attempt=1 ms=${ms(c, 200, 600)}` },
      ],
      ERROR: [
        { w: 3, gen: (c) => `POST /basket/items status=500 err=db_timeout request=r_${hex(c.rng, 6)}` },
        { w: 2, gen: (c) => `GET /catalog/search status=502 err=upstream_reset request=r_${hex(c.rng, 6)}` },
        { w: 1, gen: (c) => `POST /slots/hold status=500 err=lock_timeout zone=${zoneFor(c)} request=r_${hex(c.rng, 6)}` },
      ],
    },
  },
  {
    service: 'slot-scheduler',
    hosts: ['ss-1', 'ss-2'],
    share: 0.17,
    hours: shape(0.3, 1.0),
    pools: {
      INFO: [
        { w: 4, gen: (c) => { const z = zoneFor(c); return `recompute done zone=${z} windows=${windowsOf(z)} ms=${ms(c, 180, 700)}`; } },
        { w: 3, gen: (c) => { const z = zoneFor(c); return `hold released zone=${z} slot=${slotFor(c, z)} reason=expired`; } },
        { w: 4, gen: (c) => { const z = zoneFor(c); return `booking confirmed zone=${z} slot=${slotFor(c, z)} order=${order(c.rng)}`; } },
        { w: 2, gen: (c) => { const z = zoneFor(c); const p = ZONE_PROFILE[z]!; return `profile loaded zone=${z} profile=${p} windows=${PROFILES[p]!.windows}`; } },
      ],
      DEBUG: [
        { w: 2, gen: (c) => `profile cache refresh profiles=5 ms=${ms(c, 4, 40)}` },
        { w: 3, gen: (c) => { const z = zoneFor(c); return `window calc zone=${z} windows=${windowsOf(z)} held=${c.rng.int(0, 9)}`; } },
      ],
      WARN: [
        { w: 3, gen: (c) => `slot cache stale zone=${zoneFor(c)} age_s=${ms(c, 90, 400)}` },
        { w: 2, gen: (c) => `recompute slow zone=${zoneFor(c)} ms=${ms(c, 1500, 2600)}` },
        { w: 2, gen: (c) => { const z = zoneFor(c); return `hold conflict zone=${z} slot=${slotFor(c, z)} retry=1`; } },
      ],
      ERROR: [
        { w: 2, gen: (c) => `recompute failed zone=${zoneFor(c)} err=lock_timeout attempt=1` },
        { w: 1, gen: (c) => { const z = zoneFor(c); return `booking write failed zone=${z} slot=${slotFor(c, z)} err=version_conflict`; } },
      ],
    },
  },
  {
    service: 'inventory-sync',
    hosts: ['inv-1'],
    share: 0.14,
    hours: shape(0.5, 1.0),
    pools: {
      INFO: [
        { w: 4, gen: (c) => `upsert batch size=${ms(c, 50, 400)} changed=${ms(c, 3, 60)} ms=${ms(c, 120, 420)}` },
        { w: 4, gen: (c) => `sku sync sku=${sku(c.rng)} stock=${c.rng.int(0, 400)}` },
        { w: 2, gen: (c) => `queue depth=${metricNear(c.metrics, 'inventory_queue_depth', c.ms, 30)}` },
      ],
      DEBUG: [
        { w: 3, gen: (c) => `feed etag unchanged feed=${c.rng.pick(['supplier-a', 'supplier-b'])}` },
        { w: 2, gen: (c) => `catalogue index refreshed skus=300 ms=${ms(c, 30, 140)}` },
      ],
      WARN: [
        { w: 3, quiet: true, gen: (c) => `upstream timeout feed=${c.rng.pick(['supplier-a', 'supplier-b'])} after_ms=5000 attempt=1` },
        { w: 2, gen: (c) => `slow upsert batch size=${ms(c, 200, 500)} ms=${ms(c, 1400, 2100)}` },
        { w: 2, gen: (c) => `stock delta large sku=${sku(c.rng)} delta=${c.rng.int(80, 300)}` },
      ],
      ERROR: [
        { w: 2, gen: (c) => `upsert conflict sku=${sku(c.rng)} err=version_mismatch` },
        { w: 1, gen: (c) => `feed parse error feed=${c.rng.pick(['supplier-a', 'supplier-b'])} line=${c.rng.int(2, 900)}` },
      ],
    },
  },
  {
    service: 'picking-app',
    hosts: ['pk-1', 'pk-2', 'pk-3'],
    share: 0.22,
    hours: shape(0.05, 1.0),
    pools: {
      INFO: [
        { w: 8, gen: (c) => `scan ok device=${device(c.rng, depotOf(c.host))} sku=${sku(c.rng)} order=${order(c.rng)}` },
        { w: 2, gen: (c) => `batch started pick=PK-${hex(c.rng, 6)} lines=${ms(c, 6, 40)} depot=D${depotOf(c.host)}` },
        { w: 2, gen: (c) => `batch complete pick=PK-${hex(c.rng, 6)} lines=${ms(c, 6, 40)} ms=${ms(c, 90_000, 600_000)}` },
      ],
      DEBUG: [
        { w: 6, gen: (c) => `heartbeat device=${device(c.rng, depotOf(c.host))} battery=${c.rng.int(20, 100)}` },
        { w: 2, gen: (c) => `handheld sync device=${device(c.rng, depotOf(c.host))} queued=0` },
      ],
      WARN: [
        { w: 4, gen: (c) => `scan retry device=${device(c.rng, depotOf(c.host))} sku=${sku(c.rng)} err=slow_response ms=${ms(c, 800, 2400)}` },
        { w: 2, gen: (c) => `battery low device=${device(c.rng, depotOf(c.host))} pct=${c.rng.int(8, 19)}` },
      ],
      ERROR: [
        { w: 3, gen: (c) => `scan rejected device=${device(c.rng, depotOf(c.host))} err=barcode_checksum` },
        { w: 1, gen: (c) => `device timeout device=${device(c.rng, depotOf(c.host))} err=no_ack` },
      ],
    },
  },
  {
    service: 'route-planner',
    hosts: ['rp-1'],
    share: 0.05,
    hours: shape(0.1, 1.0),
    pools: {
      INFO: [
        { w: 3, gen: (c) => `stop note saved stop=${stop(c.rng)} note="${c.rng.pick(NOTES)}"` },
        { w: 2, gen: (c) => { const z = zoneFor(c); return `route sheet published zone=${z} stops=${ms(c, STOPS[z][0], STOPS[z][1])}`; } },
        { w: 3, gen: (c) => `stop reordered zone=${zoneFor(c)} stop=${stop(c.rng)} reason=${c.rng.pick(['customer_change', 'late_pick'])}` },
      ],
      DEBUG: [
        { w: 3, gen: (c) => `distance matrix cache ratio=0.${c.rng.int(85, 97)}` },
        { w: 2, gen: (c) => `postcode lookup ok area=PX${c.rng.int(1, 9)} ms=${ms(c, 2, 30)}` },
      ],
      WARN: [
        { w: 3, gen: (c) => `geocode miss area=PX${c.rng.int(1, 9)} retry=1` },
        { w: 1, gen: (c) => `late start zone=${zoneFor(c)} delay_s=${ms(c, 20, 140)}` },
      ],
      ERROR: [{ w: 1, gen: (c) => `solve failed zone=${zoneFor(c)} err=invalid_stop stop=${stop(c.rng)}` }],
    },
  },
  {
    service: 'notify',
    hosts: ['nt-1', 'nt-2'],
    share: 0.08,
    hours: shape(0.1, 1.0),
    pools: {
      INFO: [
        { w: 6, gen: (c) => `sent channel=${c.rng.pick(['sms', 'email'])} template=${c.rng.pick(TEMPLATES)} order=${order(c.rng)} ms=${ms(c, 30, 400)}` },
        { w: 3, gen: (c) => `queued template=${c.rng.pick(TEMPLATES)} order=${order(c.rng)} depth=${ms(c, 0, 40)}` },
      ],
      DEBUG: [{ w: 1, gen: (c) => `batch flush size=${ms(c, 5, 80)}` }],
      WARN: [
        { w: 2, gen: (c) => `queue age high age_s=${ms(c, 25, 60)}` },
        { w: 3, gen: (c) => `retry channel=sms err=gateway_busy attempt=1 order=${order(c.rng)}` },
      ],
      ERROR: [{ w: 1, gen: (c) => `send failed channel=sms err=gateway_timeout order=${order(c.rng)}` }],
    },
  },
];
const TEMPLATES = ['slot_reminder', 'picked_notice', 'out_for_delivery', 'delivered_notice', 'substitution_notice'];

/** Share of random lines at each level, tuned so the whole set is about 82/10/6/2 percent (planted lines add a little WARN). */
function drawLevel(rng: Rng): LogLevel {
  const r = rng.next();
  return r < 0.12 ? 'DEBUG' : r < 0.18 ? 'WARN' : r < 0.202 ? 'ERROR' : 'INFO';
}

const TARGET_TOTAL = 12_000;

/**
 * Background lines. Scheduled lines (hourly capacity per zone, supplier pulls, planner runs) come
 * first; the rest are random draws by service share with a daily rhythm. Lines that fall inside a
 * log shipper gap of their service are dropped, which is what the gap means.
 */
export function buildBackgroundLogs(rng: Rng, metrics: Metrics, gaps: Gap[], runs: RunPlan[]): BgLog[] {
  const out: BgLog[] = [];
  let seq = 0;
  const add = (t: number, service: Service, level: LogLevel, host: string, text: string): void => {
    if (text.length > 200) throw new Error(`log text over 200 characters: ${text}`);
    out.push({ ms: t, service, level, host, text, seq: seq++ });
  };

  // Scheduled: slot-scheduler capacity line per zone and hour.
  const zoneMinute: Record<ZoneId, number> = { Z1: 5, Z2: 20, Z3: 35, Z4: 50 };
  for (let h = 0; h < 24 * 10; h++) {
    for (const z of ['Z1', 'Z2', 'Z3', 'Z4'] as ZoneId[]) {
      const t = T0 + h * 60 * MINUTE + zoneMinute[z] * MINUTE + rng.int(0, 50) * 1000;
      if (!zoneLive(z, t)) continue;
      const p = ZONE_PROFILE[z]!;
      const offered = metricNear(metrics, slotsSeries(z), t, windowsOf(z) - 2);
      add(t, 'slot-scheduler', 'INFO', h % 2 === 0 ? 'ss-1' : 'ss-2', `zone=${z} capacity_profile=${p} capacity=${PROFILES[p]!.capacity} slots_offered=${offered}`);
    }
  }
  // Scheduled: supplier pulls every 30 minutes, alternating feeds.
  for (let k = 0; k < 48 * 10; k++) {
    const t = T0 + k * 30 * MINUTE + rng.int(0, 40) * 1000;
    const feed = k % 2 === 0 ? 'supplier-a' : 'supplier-b';
    const p95 = metricNear(metrics, 'inventory_p95_ms', t, 300);
    const dur = Math.round(p95 * (0.7 + rng.next() * 0.3));
    add(t, 'inventory-sync', 'INFO', 'inv-1', `pull complete feed=${feed} items=${rng.int(180, 520)} ms=${dur}`);
  }
  // Scheduled: planner runs.
  for (const r of runs) {
    add(r.startedMs + r.solveMs, 'route-planner', 'INFO', 'rp-1', `solve zone=${r.zone} stops=${r.stops} solved_ms=${r.solveMs} status=ok run=${r.runId}`);
  }
  // Noise bursts, so errors come in clusters as they do on real systems.
  const bursts: Array<{ at: string; n: number; span: number; service: Service; level: LogLevel; host: string; text: (r: Rng) => string }> = [
    { at: '2026-03-10T14:20:00Z', n: 7, span: 21, service: 'notify', level: 'ERROR', host: 'nt-1', text: (r) => `send failed channel=sms err=gateway_timeout order=${order(r)}` },
    { at: '2026-03-11T09:05:00Z', n: 6, span: 7, service: 'storefront-api', level: 'ERROR', host: 'sf-2', text: (r) => `POST /basket/items status=500 err=db_timeout request=r_${hex(r, 6)}` },
    { at: '2026-03-12T22:10:00Z', n: 6, span: 40, service: 'inventory-sync', level: 'WARN', host: 'inv-1', text: () => 'upstream timeout feed=supplier-b after_ms=5000 attempt=1' },
    { at: '2026-03-13T10:30:00Z', n: 6, span: 20, service: 'picking-app', level: 'WARN', host: 'pk-1', text: (r) => `scan retry device=${device(r, 1)} sku=${sku(r)} err=slow_response ms=${r.int(900, 2600)}` },
    { at: '2026-03-17T11:00:00Z', n: 4, span: 10, service: 'slot-scheduler', level: 'ERROR', host: 'ss-2', text: (r) => `recompute failed zone=Z4 err=lock_timeout attempt=${r.int(1, 3)}` },
    { at: '2026-03-17T18:30:00Z', n: 6, span: 15, service: 'storefront-api', level: 'WARN', host: 'sf-1', text: (r) => `retry upstream=slot-scheduler attempt=1 ms=${r.int(300, 700)}` },
  ];
  for (const b of bursts) {
    const base = parseTs(b.at);
    for (let i = 0; i < b.n; i++) add(base + Math.floor(((i + rng.next()) * b.span * MINUTE) / b.n), b.service, b.level, b.host, b.text(rng));
  }

  // Random lines by service share.
  const randomTotal = TARGET_TOTAL - out.length;
  for (const def of DEFS) {
    const n = Math.round(randomTotal * def.share);
    const sample = timeSampler(def.hours);
    for (let i = 0; i < n; i++) {
      const t = sample(rng);
      const level = drawLevel(rng);
      const host = rng.pick(def.hosts);
      const c: Ctx = { rng, ms: t, host, metrics, service: def.service };
      const pool = def.pools[level];
      let tpl = weighted(rng, pool);
      for (let tries = 0; tries < 6 && tpl.quiet && inStoryWindow(t, 30 * MINUTE); tries++) tpl = weighted(rng, pool);
      if (tpl.quiet && inStoryWindow(t, 30 * MINUTE)) continue;
      add(t, def.service, level, host, tpl.gen(c));
    }
  }

  const gapMs = gaps.map((g) => ({ service: g.service, a: parseTs(g.from), b: parseTs(g.to) }));
  return out.filter((l) => l.ms <= LAST_MS + 59_000 && !gapMs.some((g) => g.service === l.service && l.ms >= g.a && l.ms <= g.b));
}
