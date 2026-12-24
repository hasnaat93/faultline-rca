import type { ConfigChangeRecord, DeployRecord, DocParagraph, LogRecord, Row, SeriesName, TableName } from './schema';
import { TABLES } from './schema';
import { formatTsMinute, parseTs } from '../util/time';

/**
 * Canonical texts. One pure function per evidence kind. These strings are what quotes are
 * matched against, so they are frozen with the rest of the data contract.
 */

/** `2026-03-14T06:12:07Z slot-scheduler WARN host=ss-2 zone=Z3 capacity_profile=null capacity=0 slots_offered=0` */
export function renderLog(l: Pick<LogRecord, 'ts' | 'service' | 'level' | 'host' | 'text'>): string {
  return `${l.ts} ${l.service} ${l.level} host=${l.host} ${l.text}`;
}

/** `2026-03-14T06:10:00Z deploy slot-scheduler v2.8.0: <summary>` */
export function renderDeploy(d: Pick<DeployRecord, 'ts' | 'service' | 'version' | 'summary'>): string {
  return `${d.ts} deploy ${d.service} v${d.version.replace(/^v/, '')}: ${d.summary}`;
}

/** `2026-03-16T07:12:00Z config route-planner solver_timeout_ms: 30000 -> 3000 by ops.jlee (OPS-2291)` */
export function renderConfig(c: Pick<ConfigChangeRecord, 'ts' | 'service' | 'key' | 'old' | 'new' | 'actor' | 'ticket'>): string {
  return `${c.ts} config ${c.service} ${c.key}: ${c.old} -> ${c.new} by ${c.actor} (${c.ticket})`;
}

/** `inventory_p95_ms 2026-03-14T06:05Z = 2410`. A null point renders as `no data`. */
export function renderMetricPoint(series: SeriesName | string, ts: string, value: number | null): string {
  return `${series} ${formatTsMinute(parseTs(ts))} = ${value === null ? 'no data' : value}`;
}

/**
 * `zones{zone_id=Z3, name=Harbour Row, depot_id=D2, capacity_profile_id=null, ...}`.
 * Denied columns are omitted. Columns follow the order in `TABLES`.
 */
export function renderRow(table: TableName, row: Row): string {
  const def = TABLES[table];
  const parts: string[] = [];
  for (const c of def.columns) {
    if (def.denied.includes(c) || !(c in row)) continue;
    const v = row[c];
    parts.push(`${c}=${v === null || v === undefined ? 'null' : String(v)}`);
  }
  return `${table}{${parts.join(', ')}}`;
}

/** A document paragraph is its own canonical text. */
export function renderDoc(p: Pick<DocParagraph, 'text'>): string {
  return p.text;
}
