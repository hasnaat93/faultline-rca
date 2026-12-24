import { DATA_START, METRIC_POINTS, metricIndex, parseTs } from '../../util/time';
import type { Service, SeriesName, ZoneId } from '../schema';

/**
 * Fixed times and facts the background traffic has to respect so it never contradicts the planted
 * incidents (docs/plan.md 3.4). The scenario owns the stories; this file only keeps the noise
 * out of their way. Background data must never show a null profile, a zero-slot zone, a solver
 * timeout or a stale SKU.
 */

/** Z3 (Harbour Row) is created by a migration at this instant. Nothing about Z3 exists earlier. */
export const Z3_START = '2026-03-14T05:48:00Z';
/** First 5 minute metric point for Z3. */
export const Z3_METRIC_START = '2026-03-14T05:50:00Z';
/** Metric points from here are back to a normal profile. Before it the scenario owns Z3. */
export const Z3_LIVE_FROM = '2026-03-14T08:45:00Z';
/** Z3 metric story: normal fallback value until the deploy, then zero until recovery. */
export const Z3_ZERO_FROM = '2026-03-14T06:10:00Z';

/** The route planner timeout change (INC-1049). Background Z2 solves stop at this instant. */
export const ROUTE_TIMEOUT_CHANGE = '2026-03-16T07:12:00Z';
export const ROUTE_TIMEOUT_MS = 3000;

/** Windows in which background deploys, config changes and log gaps must not appear. */
export const STORY_WINDOWS: ReadonlyArray<readonly [string, string]> = [
  ['2026-03-14T05:00:00Z', '2026-03-14T09:30:00Z'],
  ['2026-03-16T06:30:00Z', '2026-03-16T09:00:00Z'],
  ['2026-03-18T12:30:00Z', '2026-03-18T16:30:00Z'],
];

export function inStoryWindow(ms: number, padMs = 0): boolean {
  return STORY_WINDOWS.some(([a, b]) => ms >= parseTs(a) - padMs && ms <= parseTs(b) + padMs);
}

export const T0 = parseTs(DATA_START);
export const MINUTE = 60_000;
export const DAY = 86_400_000;
export const DAYS = 10;
/** Last instant background log lines may use (the last metric point). */
export const LAST_MS = T0 + (METRIC_POINTS - 1) * 5 * MINUTE;
export const Z3_START_MS = parseTs(Z3_START);
export const Z3_LIVE_MS = parseTs(Z3_LIVE_FROM);
export const Z3_METRIC_START_IDX = metricIndex(Z3_METRIC_START);
export const ROUTE_TIMEOUT_MS_AT = parseTs(ROUTE_TIMEOUT_CHANGE);

/** Whether background traffic may mention a zone at `ms`. Z3 goes live (for noise) at 08:45. */
export function zoneLive(zone: ZoneId, ms: number): boolean {
  return zone !== 'Z3' || ms >= Z3_LIVE_MS;
}

/** The metric series that stop having data while a service's logs are missing. */
export const SERVICE_SERIES: Record<Service, readonly SeriesName[]> = {
  'storefront-api': ['storefront_5xx_rate'],
  'slot-scheduler': ['slots_offered_z1', 'slots_offered_z2', 'slots_offered_z3', 'slots_offered_z4'],
  'inventory-sync': ['inventory_p95_ms', 'inventory_queue_depth'],
  'picking-app': ['scan_error_rate'],
  'route-planner': ['solve_ms_z1', 'solve_ms_z2'],
  notify: ['notify_queue_age_s'],
};

export const ZONE_NAMES: Record<ZoneId, string> = { Z1: 'Millbank', Z2: 'Eastgate', Z3: 'Harbour Row', Z4: 'Hillcrest' };
export const ZONE_DEPOT: Record<ZoneId, string> = { Z1: 'D1', Z2: 'D1', Z3: 'D2', Z4: 'D3' };
/** Capacity profile each zone has in the current state of the data. */
export const ZONE_PROFILE: Record<ZoneId, string> = { Z1: 'std-wkday', Z2: 'std-wkday', Z3: 'std-sat', Z4: 'std-lite' };
export const PROFILES: Record<string, { name: string; windows: number; capacity: number; updated: string }> = {
  'std-default': { name: 'Standard default', windows: 12, capacity: 24, updated: '2025-09-01T08:00:00Z' },
  'std-wkday': { name: 'Weekday standard', windows: 14, capacity: 30, updated: '2025-12-08T10:30:00Z' },
  'std-sat': { name: 'Saturday and growth zones', windows: 14, capacity: 28, updated: '2026-02-20T11:15:00Z' },
  'std-lite': { name: 'Small zone', windows: 12, capacity: 18, updated: '2025-11-17T09:45:00Z' },
  'std-xl': { name: 'Large zone', windows: 16, capacity: 40, updated: '2026-01-12T14:00:00Z' },
};
