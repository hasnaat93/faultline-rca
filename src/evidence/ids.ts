import type { EvidenceKind } from './kinds';

/**
 * Evidence id formats. Do not change them: recordings quote them.
 *   log     LOG-000412                         6 digits, assigned after sorting by (ts, service, seq)
 *   deploy  DEP-0232                           4 digits, explicit for scenario rows
 *   config  CFG-0420                           4 digits
 *   metric  MET-inventory_p95_ms-20260314T0605 series + UTC minute
 *   row     ROW-zones-Z3                       table + primary key value
 *   doc     DOC-rb-slots-3                     file slug + 1-based paragraph number
 */
export const LOG_ID_RE = /^LOG-\d{6}$/;
export const DEPLOY_ID_RE = /^DEP-\d{4}$/;
export const CONFIG_ID_RE = /^CFG-\d{4}$/;
export const METRIC_ID_RE = /^MET-([a-z0-9_]+)-(\d{8}T\d{4})$/;
export const ROW_ID_RE = /^ROW-([a-z_]+)-(.+)$/;
export const DOC_ID_RE = /^DOC-(.+)-(\d+)$/;

export const logId = (n: number): string => `LOG-${String(n).padStart(6, '0')}`;
export const deployId = (n: number): string => `DEP-${String(n).padStart(4, '0')}`;
export const configId = (n: number): string => `CFG-${String(n).padStart(4, '0')}`;
/** `tsMinute` is the UTC minute as `YYYYMMDDTHHMM`. */
export const metricId = (series: string, tsMinute: string): string => `MET-${series}-${tsMinute}`;
export const rowId = (table: string, pk: string | number): string => `ROW-${table}-${pk}`;
export const docId = (fileSlug: string, n: number): string => `DOC-${fileSlug}-${n}`;

/** `2026-03-14T06:05:00Z` or `...T06:05Z` to `20260314T0605`. */
export function tsToMinuteStamp(ts: string): string {
  return ts.slice(0, 16).replace(/[-:]/g, '');
}

/** Kind of an id by its prefix and shape, or null if it is not a well-formed evidence id. */
export function kindOfId(id: string): EvidenceKind | null {
  if (LOG_ID_RE.test(id)) return 'log';
  if (DEPLOY_ID_RE.test(id)) return 'deploy';
  if (CONFIG_ID_RE.test(id)) return 'config';
  if (METRIC_ID_RE.test(id)) return 'metric';
  if (ROW_ID_RE.test(id)) return 'row';
  if (DOC_ID_RE.test(id)) return 'doc';
  return null;
}
