import type { Rng } from '../rng';
import { formatTs } from '../../util/time';
import { DAYS, LAST_MS, T0 } from './anchors';

export const pad = (n: number, w: number): string => String(n).padStart(w, '0');
export const tsOf = (ms: number): string => formatTs(ms);

/** `20260314` from epoch ms (UTC). */
export function dateStamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1, 2)}${pad(d.getUTCDate(), 2)}`;
}
export function isoDate(ms: number): string {
  return tsOf(ms).slice(0, 10);
}
/** Hour and minute of the UTC day, as `HHMM`. */
export function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCHours(), 2)}${pad(d.getUTCMinutes(), 2)}`;
}

export interface Weighted {
  w: number;
}
/** Weighted pick. Weights are plain numbers; the sum is computed in a fixed order. */
export function weighted<T extends Weighted>(rng: Rng, items: readonly T[]): T {
  let total = 0;
  for (const i of items) total += i.w;
  let x = rng.next() * total;
  for (const i of items) {
    x -= i.w;
    if (x < 0) return i;
  }
  return items[items.length - 1] as T;
}

/** Day factor for the ten days, Monday 2026-03-09 first. */
export const DAY_FACTOR = [1.0, 0.95, 0.95, 1.0, 1.1, 1.25, 0.9, 1.0, 0.95, 0.95] as const;

/** Demand curve by UTC hour, 0 to 1. Linear interpolation only (no transcendental functions). */
export const DEMAND_BY_HOUR = [
  0.05, 0.03, 0.02, 0.02, 0.04, 0.1, 0.3, 0.65, 0.85, 0.7, 0.5, 0.5, 0.65, 0.6, 0.45, 0.45, 0.55, 0.75, 0.9, 1.0, 0.85, 0.55, 0.25, 0.1,
] as const;

export function demandAt(ms: number): number {
  const minutes = Math.floor((ms - T0) / 60_000) % 1440;
  const h = Math.floor(minutes / 60);
  const f = (minutes % 60) / 60;
  const a = DEMAND_BY_HOUR[h] as number;
  const b = DEMAND_BY_HOUR[(h + 1) % 24] as number;
  return a + (b - a) * f;
}

/** Sampler for random event times over the ten days. `hourWeights` has 24 entries. */
export function timeSampler(hourWeights: readonly number[]): (rng: Rng) => number {
  const cells: number[] = [];
  let acc = 0;
  for (let d = 0; d < DAYS; d++) {
    for (let h = 0; h < 24; h++) {
      acc += (hourWeights[h] as number) * (DAY_FACTOR[d] as number);
      cells.push(acc);
    }
  }
  return (rng) => {
    const x = rng.next() * acc;
    let lo = 0;
    let hi = cells.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((cells[mid] as number) > x) hi = mid;
      else lo = mid + 1;
    }
    const day = Math.floor(lo / 24);
    const hour = lo % 24;
    const ms = T0 + ((day * 24 + hour) * 60 + rng.int(0, 59)) * 60_000 + rng.int(0, 59) * 1000;
    return Math.min(ms, LAST_MS);
  };
}

/** Hour weights: a business-day shape scaled by a base level and a floor for the night. */
export function shape(floor: number, peak: number): number[] {
  return DEMAND_BY_HOUR.map((d) => floor + (peak - floor) * d);
}

export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Integer in [lo, hi] shaped to cluster around the middle (sum of two uniforms). */
export function bell(rng: Rng, lo: number, hi: number): number {
  const a = rng.next();
  const b = rng.next();
  return Math.round(lo + ((a + b) / 2) * (hi - lo));
}
