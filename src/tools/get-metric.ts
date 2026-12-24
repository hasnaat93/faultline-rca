import { LIMITS } from '../contract/schemas';
import type { GetMetricArgs } from '../contract/schemas';
import type { CitableItem, GetMetricResult } from '../contract/types';
import { renderMetricPoint } from '../data/render';
import { metricId, tsToMinuteStamp } from '../evidence/ids';
import { parseTs } from '../util/time';
import { citable } from './citable';
import { parseWindow } from './paging';
import { ToolInputError } from './types';
import type { ToolContext } from './types';

const STEP_MS = { '5m': 5 * 60_000, '15m': 15 * 60_000, '60m': 60 * 60_000 } as const;
const STEPS = ['5m', '15m', '60m'] as const;

interface Bucket {
  /** Timestamp of the 5 minute point that gave the value (the last non-null one), or the last grid point of an all-null bucket. */
  ts: string;
  value: number | null;
}

/** `2026-03-14T06:10:00Z` to `14T0610`. */
function compactLabel(ts: string): string {
  return `${ts.slice(8, 10)}T${ts.slice(11, 13)}${ts.slice(14, 16)}`;
}

/**
 * Handler for get_metric (docs/plan.md 3.6).
 *
 * Buckets start at `from` and are `step` long; the last one is cut at `to` (exclusive). The value
 * of a bucket is its last non-null 5 minute point, and the bucket is labelled with that point's
 * time, so a label is always the time of a real point that `get_evidence` can return. A bucket
 * with only nulls has value null and is labelled with its last grid point. A bucket with no grid
 * point at all (outside the data) is left out.
 *
 * `stats` are over the non-null bucket values; `first` and `last` are the first and last of them.
 * `citable` holds the first and last non-null bucket points and the points where the bucket value
 * changed most compared with the previous non-null bucket (largest absolute change first, ties by
 * time), at most 8 in all, in time order. A change point is the later bucket's point.
 */
export function getMetric(input: GetMetricArgs, ctx: ToolContext): GetMetricResult {
  const { fromMs, toMs } = parseWindow(input.from, input.to);
  const stepMs = STEP_MS[input.step];
  const max = LIMITS.get_metric.maxBuckets;
  const count = (s: (typeof STEPS)[number]): number => Math.ceil((toMs - fromMs) / STEP_MS[s]);
  const n = count(input.step);
  if (n > max) {
    const fits = STEPS.find((s) => STEP_MS[s] > stepMs && count(s) <= max);
    if (fits) {
      throw new ToolInputError('step', `${n} buckets at step ${input.step}, at most ${max}; use step ${fits} (${count(fits)} buckets) or a shorter window`);
    }
    const longest = STEPS[STEPS.length - 1]!;
    const fitMs = Math.min(toMs, fromMs + max * STEP_MS[longest]);
    throw new ToolInputError(
      'to',
      `${n} buckets at step ${input.step}, at most ${max}, and even step ${longest} needs ${count(longest)}; use to <= ${new Date(fitMs).toISOString().replace(/\.\d{3}Z$/, 'Z')} (48 h from from) at step ${longest}`,
    );
  }

  const points = ctx.store.metricPoints(input.series, input.from, input.to);
  const buckets: Bucket[] = [];
  let current = -1;
  for (const p of points) {
    const idx = Math.floor((parseTs(p.ts) - fromMs) / stepMs);
    if (idx !== current) {
      buckets.push({ ts: p.ts, value: p.value });
      current = idx;
    } else {
      const b = buckets[buckets.length - 1]!;
      // Last non-null point wins; an all-null bucket keeps moving to its last grid point.
      if (p.value !== null || b.value === null) {
        b.ts = p.ts;
        b.value = p.value;
      }
    }
  }

  const live = buckets.filter((b): b is Bucket & { value: number } => b.value !== null);
  const values = live.map((b) => b.value);
  const stats: GetMetricResult['stats'] = {
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
    first: values.length ? values[0]! : null,
    last: values.length ? values[values.length - 1]! : null,
  };

  const chosen = new Map<string, Bucket & { value: number }>();
  const add = (b: (Bucket & { value: number }) | undefined): void => {
    if (b && !chosen.has(b.ts)) chosen.set(b.ts, b);
  };
  const maxCitable = LIMITS.get_metric.maxCitable;
  add(live[0]);
  add(live[live.length - 1]);
  const changes = live
    .slice(1)
    .map((b, i) => ({ b, delta: Math.abs(b.value - live[i]!.value) }))
    .filter((c) => c.delta > 0)
    .sort((a, b) => b.delta - a.delta || (a.b.ts < b.b.ts ? -1 : a.b.ts > b.b.ts ? 1 : 0));
  for (const c of changes) {
    if (chosen.size >= maxCitable) break;
    add(c.b);
  }
  const citableItems: CitableItem[] = [...chosen.values()]
    .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
    .filter((b) => ctx.store.getEvidence(metricId(input.series, tsToMinuteStamp(b.ts))) !== null)
    .map((b) => citable(metricId(input.series, tsToMinuteStamp(b.ts)), renderMetricPoint(input.series, b.ts, b.value), ctx.taint));

  return {
    series: input.series,
    step: input.step,
    ym: (points[0]?.ts ?? input.from).slice(0, 7),
    points: buckets.map((b): [string, number | null] => [compactLabel(b.ts), b.value]),
    stats,
    citable: citableItems,
    truncated: false,
  };
}
