import type { LogLevel, SeriesName, Service } from '../schema';
import type { MetricPatch, PlantedLog } from '../scenario-types';
import type { KeyName } from '../keys';
import { formatTs, metricIndex, metricTs, parseTs, METRIC_POINTS } from '../../util/time';

/** Days used by the planted incidents (all UTC). */
export const DAY_1042 = '2026-03-14';
export const DAY_1049 = '2026-03-16';
export const DAY_1057 = '2026-03-18';

/** `at('2026-03-14', '06:10')` or `at('2026-03-14', '06:12:07')` to `2026-03-14T06:12:07Z`. */
export function at(day: string, hms: string): string {
  const t = hms.length === 5 ? `${hms}:00` : hms;
  return `${day}T${t}Z`;
}

/** Timestamp `seconds` after `base`. */
export function plus(base: string, seconds: number): string {
  return formatTs(parseTs(base) + seconds * 1000);
}

/** Host names, one or two per service. */
export const HOSTS: Record<Service, readonly string[]> = {
  'storefront-api': ['sf-1', 'sf-2'],
  'slot-scheduler': ['ss-1', 'ss-2'],
  'inventory-sync': ['inv-1'],
  'picking-app': ['pk-1'],
  'route-planner': ['rp-1'],
  notify: ['nt-1'],
};

export function line(
  ts: string,
  service: Service,
  level: LogLevel,
  host: string,
  text: string,
  tag?: KeyName,
): PlantedLog {
  return tag === undefined ? { ts, service, level, host, text } : { ts, service, level, host, text, tag };
}

/** Points at every 5-minute step from `from` to `to`, both included. `fn` gets the point timestamp. */
export function patchRange(
  series: SeriesName,
  from: string,
  to: string,
  fn: (ts: string, i: number) => number | null,
): MetricPatch {
  const i0 = metricIndex(from);
  const i1 = metricIndex(to);
  const points: MetricPatch['points'] = [];
  for (let i = i0; i <= i1; i++) {
    const ts = metricTs(i);
    points.push({ ts, value: fn(ts, i) });
  }
  return { series, points };
}

/** A patch covering every one of the 2,880 points. */
export function patchAll(series: SeriesName, fn: (ts: string, i: number) => number | null): MetricPatch {
  const points: MetricPatch['points'] = [];
  for (let i = 0; i < METRIC_POINTS; i++) {
    const ts = metricTs(i);
    points.push({ ts, value: fn(ts, i) });
  }
  return { series, points };
}

/** Same-length lexical comparison works because timestamps are fixed-width ISO strings. */
export const before = (ts: string, limit: string): boolean => ts < limit;
export const atOrAfter = (ts: string, limit: string): boolean => ts >= limit;
