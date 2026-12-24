import type { Evidence } from '../evidence/kinds';
import type {
  Cell,
  Dataset,
  DocKind,
  LogLevel,
  Row,
  SeriesName,
  Service,
} from './schema';
import { notImplemented } from '../util/stable';

/** A log line as tools return it: id plus the canonical text from `renderLog`. */
export interface LogItem {
  id: string;
  ts: string;
  service: Service;
  level: LogLevel;
  /** Canonical text. */
  text: string;
}

export interface ChangeItem {
  id: string;
  ts: string;
  kind: 'deploy' | 'config';
  service: Service;
  /** Canonical text. */
  text: string;
}

export interface DocHit {
  id: string;
  kind: DocKind;
  /** Canonical text (the paragraph). */
  text: string;
  /** Term-frequency score, higher is better. Not shown to the model. */
  score: number;
}

export interface MetricPoint {
  /** `YYYY-MM-DDTHH:MM:SSZ` of the 5 minute point. */
  ts: string;
  value: number | null;
}

export interface SourceInfo {
  datasetHash: string | null;
  from: string;
  to: string;
  services: string[];
  series: string[];
  tables: Array<{ table: string; columns: string[]; rows: number }>;
  counts: { logs: number; deploys: number; configChanges: number; docs: number };
}

/**
 * The only way tools reach data. Implemented over an in-memory SQLite (`db.ts`) plus the docs
 * index. All methods are synchronous and read-only. Denied columns never appear in any result.
 * Tools add validation, limits, caps and cursors on top; the store applies exactly the limits it
 * is given.
 */
export interface Store {
  info(): SourceInfo;
  /** Any citable id of any kind, with its canonical text. Null if the id does not exist. */
  getEvidence(id: string): Evidence | null;

  /** `from` inclusive, `to` exclusive. Returns up to `limit + 1` items so the caller can see if more exist. */
  searchLogs(q: {
    from: string;
    to: string;
    service?: Service;
    levelMin: LogLevel;
    /** Case-insensitive substring (`instr`), no regex. */
    contains?: string;
    limit: number;
    order: 'asc' | 'desc';
  }): LogItem[];
  /** The line, `before` lines before and `after` lines after it (all services, or only its own service). Null if the id is unknown. Ascending by id. */
  getLogContext(id: string, before: number, after: number, sameService: boolean): LogItem[] | null;

  /** 5-minute points with `from <= ts < to`, ascending. */
  metricPoints(series: SeriesName, from: string, to: string): MetricPoint[];
  /** `from` inclusive, `to` exclusive, ascending by ts then id; up to `limit + 1` items. */
  listChanges(q: { from: string; to: string; service?: Service; kind?: 'deploy' | 'config'; limit: number }): ChangeItem[];

  /**
   * Runs SQL produced by `tools/query-builder.ts` with bound parameters. The connection has an
   * authorizer that denies everything except SELECT on the ten tables and a short list of
   * functions (count, lower, instr, like, ...). Throws on anything else.
   */
  execRows(sql: string, params: ReadonlyArray<string | number | null>): Row[];

  /** Term-frequency ranking over paragraphs, best first. */
  searchDocs(q: { query: string; kind?: DocKind; limit: number }): DocHit[];

  /** Every log line and document paragraph (id, canonical text), for the injection scan. */
  scannable(): Iterable<{ id: string; text: string }>;
}

export interface CreateStoreOptions {
  datasetHash?: string;
  /** Evidence ids to remove for this store only (see `applyDrops` in `drop.ts` for the exact meaning per kind). */
  dropIds?: ReadonlySet<string>;
}

/** Builds the store from a dataset: `applyDrops` first, then in-memory SQLite (via `db.ts`) and the docs index. */
export function createStore(_dataset: Dataset, _opts?: CreateStoreOptions): Store {
  return notImplemented('createStore');
}

export type { Cell };
