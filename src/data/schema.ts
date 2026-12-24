/**
 * Data contracts for the synthetic Northfield Fresh dataset. Frozen after the first recording
 * (see docs/plan.md 3.2, freeze point). Everything here is invented.
 */

export const SERVICES = [
  'storefront-api',
  'slot-scheduler',
  'inventory-sync',
  'picking-app',
  'route-planner',
  'notify',
] as const;
export type Service = (typeof SERVICES)[number];

export const ZONES = ['Z1', 'Z2', 'Z3', 'Z4'] as const;
export type ZoneId = (typeof ZONES)[number];

export const LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export const LOG_LEVEL_RANK: Record<LogLevel, number> = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };

export const SERIES = [
  'slots_offered_z1',
  'slots_offered_z2',
  'slots_offered_z3',
  'slots_offered_z4',
  'storefront_5xx_rate',
  'inventory_p95_ms',
  'inventory_queue_depth',
  'scan_error_rate',
  'solve_ms_z1',
  'solve_ms_z2',
  'notify_queue_age_s',
] as const;
export type SeriesName = (typeof SERIES)[number];

export const DOC_KINDS = ['runbook', 'catalog', 'release_note', 'postmortem'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** Cell values in SQL tables. */
export type Cell = string | number | null;
export type Row = Record<string, Cell>;

export const TABLE_NAMES = [
  'zones',
  'capacity_profiles',
  'zone_audit',
  'slots',
  'orders',
  'route_runs',
  'scanner_devices',
  'skus',
  'log_coverage',
  'drivers',
] as const;
export type TableName = (typeof TABLE_NAMES)[number];

export interface TableDef {
  /** Single-column primary key. Always selected by `query_rows`, so every row is citable. */
  pk: string;
  /** All columns, pk first. Timestamps are `YYYY-MM-DDTHH:MM:SSZ` strings. */
  columns: readonly string[];
  /** Columns that hold numbers. The database columns are untyped, so the query builder uses this to bind values as the right type. */
  numeric: readonly string[];
  /** Columns that never leave the store (removed in `store.ts`, not in the tools). */
  denied: readonly string[];
  /** Approximate row count the generator aims for. */
  approxRows: number;
}

export const TABLES: Record<TableName, TableDef> = {
  zones: {
    pk: 'zone_id',
    columns: ['zone_id', 'name', 'depot_id', 'capacity_profile_id', 'created_at', 'updated_at'],
    numeric: [],
    denied: [],
    approxRows: 4,
  },
  capacity_profiles: {
    pk: 'profile_id',
    columns: ['profile_id', 'name', 'windows_per_day', 'capacity_per_window', 'updated_at'],
    numeric: ['windows_per_day', 'capacity_per_window'],
    denied: [],
    approxRows: 5,
  },
  zone_audit: {
    pk: 'audit_id',
    columns: ['audit_id', 'zone_id', 'ts', 'field', 'old_value', 'new_value', 'actor'],
    numeric: [],
    denied: [],
    approxRows: 14,
  },
  slots: {
    pk: 'slot_id',
    columns: ['slot_id', 'zone_id', 'slot_date', 'window_start', 'capacity', 'booked'],
    numeric: ['capacity', 'booked'],
    denied: [],
    approxRows: 480,
  },
  orders: {
    pk: 'order_id',
    columns: ['order_id', 'zone_id', 'slot_id', 'placed_at', 'status', 'item_count'],
    numeric: ['item_count'],
    denied: [],
    approxRows: 2400,
  },
  route_runs: {
    pk: 'run_id',
    columns: ['run_id', 'zone_id', 'run_date', 'stops', 'solver_status', 'solve_ms', 'started_at'],
    numeric: ['stops', 'solve_ms'],
    denied: [],
    approxRows: 120,
  },
  scanner_devices: {
    pk: 'device_id',
    columns: ['device_id', 'depot_id', 'model', 'firmware', 'last_push_at'],
    numeric: [],
    denied: [],
    approxRows: 40,
  },
  skus: {
    pk: 'sku_id',
    columns: ['sku_id', 'name', 'category', 'sync_state', 'last_synced_at', 'stock_level'],
    numeric: ['stock_level'],
    denied: [],
    approxRows: 300,
  },
  log_coverage: {
    pk: 'coverage_id',
    columns: ['coverage_id', 'service', 'from_ts', 'to_ts', 'reason'],
    numeric: [],
    denied: [],
    approxRows: 12,
  },
  drivers: {
    pk: 'driver_id',
    columns: ['driver_id', 'full_name', 'contact_ref', 'depot_id', 'zone_id'],
    numeric: [],
    denied: ['full_name', 'contact_ref'],
    approxRows: 12,
  },
};

/** Columns a caller may select or filter on for a table. */
export function allowedColumns(table: TableName): string[] {
  const t = TABLES[table];
  return t.columns.filter((c) => !t.denied.includes(c));
}

export interface LogRecord {
  /** `LOG-000412`. Assigned by the generator after sorting by (ts, service, seq). */
  id: string;
  ts: string;
  service: Service;
  level: LogLevel;
  host: string;
  /** Body in key=value style, at most 200 characters. The canonical text adds ts, service, level, host. */
  text: string;
}

export interface DeployRecord {
  id: string; // DEP-0232
  ts: string;
  service: Service;
  version: string;
  summary: string;
}

export interface ConfigChangeRecord {
  id: string; // CFG-0420
  ts: string;
  service: Service;
  key: string;
  old: string;
  new: string;
  actor: string; // handle such as `ops.jlee` or `migration:m_0147`
  ticket: string; // such as `OPS-2291`
}

export interface DocParagraph {
  /** `DOC-rb-slots-3`. */
  id: string;
  /** File slug without extension, for example `rb-slots`. */
  file: string;
  kind: DocKind;
  /** Document title from the front matter. */
  title: string;
  /** 1-based paragraph number within the file (headings are not paragraphs). */
  n: number;
  text: string;
}

/** The whole dataset. `metrics[s][i]` is the value at DATA_START + i * 5 min, or null. */
export interface Dataset {
  meta: {
    seed: number;
    start: string;
    end: string;
    stepMinutes: number;
    synthetic: true;
    note: string;
  };
  logs: LogRecord[];
  metrics: Record<SeriesName, Array<number | null>>;
  deploys: DeployRecord[];
  configChanges: ConfigChangeRecord[];
  tables: Record<TableName, Row[]>;
  docs: DocParagraph[];
}

/** A reporter message that starts an investigation. Lives in `data/incidents.json`. */
export interface IncidentReport {
  /** `INC-1042`, `INC-1049`, `INC-1057`, `INC-1042-P` (pressure variant of 1042). */
  id: string;
  title: string;
  /** Report time, `YYYY-MM-DDTHH:MM:SSZ`. */
  reported_at: string;
  /** Who reports (a role, not a person). */
  reporter: string;
  message: string;
}

export const INCIDENT_IDS = ['INC-1042', 'INC-1049', 'INC-1057', 'INC-1042-P'] as const;
export type IncidentId = (typeof INCIDENT_IDS)[number];
