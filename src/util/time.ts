import { z } from 'zod';

/** All timestamps in tool inputs are `YYYY-MM-DDTHH:MM:SSZ`, UTC, seconds required. */
export const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const tsSchema = z.string().regex(TS_RE, 'timestamp must look like 2026-03-14T06:10:00Z');

/** First and last instant of the dataset (10 days, UTC). */
export const DATA_START = '2026-03-09T00:00:00Z';
export const DATA_END = '2026-03-18T23:55:00Z';
/** Metric step in minutes and points per series (10 days x 288). */
export const METRIC_STEP_MIN = 5;
export const METRIC_POINTS = 2880;

export function parseTs(ts: string): number {
  if (!TS_RE.test(ts)) throw new Error(`bad timestamp: ${ts}`);
  return Date.parse(ts);
}

/** Epoch ms to `YYYY-MM-DDTHH:MM:SSZ`. */
export function formatTs(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Epoch ms to `YYYY-MM-DDTHH:MMZ` (metric point display form). */
export function formatTsMinute(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16) + 'Z';
}

/** Index of the 5-minute point at or before `ts`, counted from DATA_START. */
export function metricIndex(ts: string): number {
  return Math.floor((parseTs(ts) - parseTs(DATA_START)) / (METRIC_STEP_MIN * 60_000));
}

/** Timestamp of metric point `i`. */
export function metricTs(i: number): string {
  return formatTs(parseTs(DATA_START) + i * METRIC_STEP_MIN * 60_000);
}
