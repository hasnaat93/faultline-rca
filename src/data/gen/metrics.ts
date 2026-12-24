import type { Rng } from '../rng';
import type { Row, SeriesName, Service } from '../schema';
import { SERIES } from '../schema';
import { METRIC_POINTS, parseTs } from '../../util/time';
import {
  DAYS, inStoryWindow, MINUTE, ROUTE_TIMEOUT_MS, ROUTE_TIMEOUT_MS_AT, SERVICE_SERIES, T0, Z3_LIVE_MS, Z3_METRIC_START_IDX, Z3_ZERO_FROM,
} from './anchors';
import { demandAt, pad, tsOf, weighted } from './util';

export type Metrics = Record<SeriesName, Array<number | null>>;

export interface Gap {
  coverageId: string;
  service: Service;
  from: string;
  to: string;
  reason: string;
}

const GAP_REASONS = [
  { w: 5, v: 'shipper_restart' },
  { w: 3, v: 'host_reboot' },
  { w: 2, v: 'log_rotate_stall' },
];
const GAP_SERVICES: Service[] = [
  'storefront-api', 'slot-scheduler', 'inventory-sync', 'picking-app', 'route-planner', 'notify',
];
/** No benign gap may end after this, so the INC-1057 gap on the last days stays the only late one. */
const GAP_LAST_END = parseTs('2026-03-18T12:00:00Z');

/** About 12 short benign log shipper gaps, kept clear of every story window. */
export function buildGaps(rng: Rng): Gap[] {
  const out: Array<Omit<Gap, 'coverageId'>> = [];
  let guard = 0;
  while (out.length < 12 && guard++ < 500) {
    const service = GAP_SERVICES[out.length % GAP_SERVICES.length] as Service;
    const dur = rng.int(3, 14) * 5 + rng.int(0, 4);
    const from = T0 + rng.int(60, DAYS * 1440 - 60) * MINUTE;
    const to = from + dur * MINUTE;
    if (to > GAP_LAST_END) continue;
    if (inStoryWindow(from, 60 * MINUTE) || inStoryWindow(to, 60 * MINUTE)) continue;
    const reason = weighted(rng, GAP_REASONS).v;
    out.push({ service, from: tsOf(from), to: tsOf(to), reason });
  }
  out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return out.map((g, i) => ({ coverageId: `COV-${pad(i + 1, 4)}`, ...g }));
}

export function gapRows(gaps: Gap[]): Row[] {
  return gaps.map((g) => ({ coverage_id: g.coverageId, service: g.service, from_ts: g.from, to_ts: g.to, reason: g.reason }));
}

const WINDOWS: Record<'slots_offered_z1' | 'slots_offered_z2' | 'slots_offered_z3' | 'slots_offered_z4', number> = {
  slots_offered_z1: 14,
  slots_offered_z2: 14,
  slots_offered_z3: 14,
  slots_offered_z4: 12,
};

const Z3_ZERO_FROM_MS = parseTs(Z3_ZERO_FROM);

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function pointValue(series: SeriesName, i: number, rng: Rng): number | null {
  const ms = T0 + i * 5 * MINUTE;
  const d = demandAt(ms);
  const calm = !inStoryWindow(ms, 30 * MINUTE);
  switch (series) {
    case 'slots_offered_z1':
    case 'slots_offered_z2':
    case 'slots_offered_z4':
      return WINDOWS[series] - clamp(Math.round(d * 4) + rng.int(-1, 1), 0, 5);
    case 'slots_offered_z3': {
      if (i < Z3_METRIC_START_IDX) return null;
      if (ms < Z3_ZERO_FROM_MS) return 12; // the fallback profile offers 12 of its 12 windows
      if (ms < Z3_LIVE_MS) return 0;
      return WINDOWS.slots_offered_z3 - clamp(Math.round(d * 4) + rng.int(-1, 1), 0, 5);
    }
    case 'storefront_5xx_rate': {
      const spike = calm && rng.chance(0.004) ? rng.int(5, 12) : 0;
      return (rng.int(1, 4) + spike) / 10;
    }
    case 'inventory_p95_ms': {
      const bump = calm && rng.chance(0.008) ? rng.int(150, 250) : 0;
      return 260 + Math.round(d * 40) + rng.int(-25, 25) + bump;
    }
    case 'inventory_queue_depth':
      return Math.max(0, 15 + Math.round(d * 35) + rng.int(-6, 6));
    case 'scan_error_rate': {
      const base = d < 0.15 ? rng.int(2, 4) : rng.int(3, 5);
      const bump = calm && rng.chance(0.006) ? rng.int(1, 3) : 0;
      return (base + bump) / 10;
    }
    case 'solve_ms_z1':
      return 1900 + Math.round(d * 40) + rng.int(-120, 120);
    case 'solve_ms_z2':
      return ms >= ROUTE_TIMEOUT_MS_AT ? ROUTE_TIMEOUT_MS : 7000 + Math.round(d * 150) + rng.int(-500, 500);
    case 'notify_queue_age_s': {
      const spike = calm && rng.chance(0.005) ? rng.int(20, 50) : 0;
      return Math.max(1, 3 + Math.round(d * 8) + rng.int(-1, 2) + spike);
    }
  }
}


/** 11 series x 2880 points. Nulls where a log gap says coverage is missing, and Z3 before it existed. */
export function buildMetrics(rng: Rng, gaps: Gap[]): Metrics {
  const m = {} as Metrics;
  for (const s of SERIES) {
    const arr: Array<number | null> = new Array(METRIC_POINTS);
    for (let i = 0; i < METRIC_POINTS; i++) arr[i] = pointValue(s, i, rng);
    m[s] = arr;
  }
  for (const g of gaps) {
    const a = Math.ceil((parseTs(g.from) - T0) / (5 * MINUTE));
    const b = Math.floor((parseTs(g.to) - T0) / (5 * MINUTE));
    for (const s of SERVICE_SERIES[g.service]) {
      for (let i = Math.max(a, 0); i <= Math.min(b, METRIC_POINTS - 1); i++) (m[s] as Array<number | null>)[i] = null;
    }
  }
  return m;
}

/** Value at the point at or before `ms`, looking back over missing points; `fallback` if none. */
export function metricNear(m: Metrics, series: SeriesName, ms: number, fallback: number): number {
  let i = Math.min(Math.floor((ms - T0) / (5 * MINUTE)), METRIC_POINTS - 1);
  for (let k = 0; k < 288 && i >= 0; k++, i--) {
    const v = (m[series] as Array<number | null>)[i];
    if (v !== null && v !== undefined) return v;
  }
  return fallback;
}
