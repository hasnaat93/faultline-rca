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
import { asciiLower, openDb } from './db';
import { applyDrops } from './drop';
import { buildDocsIndex } from './docs-index';
import { renderConfig, renderDeploy, renderDoc, renderLog, renderMetricPoint, renderRow } from './render';
import { allowedColumns, LOG_LEVEL_RANK, SERIES, SERVICES, TABLE_NAMES, TABLES } from './schema';
import type { TableName } from './schema';
import { kindOfId, metricId, ROW_ID_RE, tsToMinuteStamp } from '../evidence/ids';
import { METRIC_POINTS, METRIC_STEP_MIN, DATA_START, metricTs, parseTs } from '../util/time';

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
export function createStore(dataset: Dataset, opts: CreateStoreOptions = {}): Store {
  const data = opts.dropIds && opts.dropIds.size > 0 ? applyDrops(dataset, opts.dropIds) : dataset;
  const db = openDb(data);
  const docs = buildDocsIndex(data.docs);
  const docById = new Map(data.docs.map((d) => [d.id, d]));

  // Rows by primary key for `getEvidence`. Denied columns are removed before they are stored here.
  const rowsByPk = new Map<TableName, Map<string, Row>>();
  for (const t of TABLE_NAMES) {
    const cols = allowedColumns(t);
    const pk = TABLES[t].pk;
    const m = new Map<string, Row>();
    for (const r of data.tables[t] ?? []) {
      const clean: Row = {};
      for (const c of cols) clean[c] = r[c] === undefined ? null : (r[c] as Cell);
      m.set(String(r[pk]), clean);
    }
    rowsByPk.set(t, m);
  }

  const asLog = (r: Row): LogItem => ({
    id: r.id as string,
    ts: r.ts as string,
    service: r.service as Service,
    level: r.level as LogLevel,
    text: renderLog({
      ts: r.ts as string,
      service: r.service as Service,
      level: r.level as LogLevel,
      host: r.host as string,
      text: r.body as string,
    }),
  });
  const LOG_SELECT = 'SELECT "id", "ts", "service", "level", "host", "body" FROM "logs"';

  const asChange = (kind: 'deploy' | 'config', r: Row): ChangeItem => ({
    id: r.id as string,
    ts: r.ts as string,
    kind,
    service: r.service as Service,
    text:
      kind === 'deploy'
        ? renderDeploy({ ts: r.ts as string, service: r.service as Service, version: r.version as string, summary: r.summary as string })
        : renderConfig({
            ts: r.ts as string,
            service: r.service as Service,
            key: r.key as string,
            old: r.old as string,
            new: r.new as string,
            actor: r.actor as string,
            ticket: r.ticket as string,
          }),
  });
  const DEPLOY_COLS = '"id", "ts", "service", "version", "summary"';
  const CONFIG_COLS = '"id", "ts", "service", "key", "old", "new", "actor", "ticket"';

  const changeRows = (kind: 'deploy' | 'config', qy: { from: string; to: string; service?: Service; limit: number }): ChangeItem[] => {
    const table = kind === 'deploy' ? 'deploys' : 'config_changes';
    const where = ['"ts" >= ?', '"ts" < ?'];
    const params: Array<string | number> = [qy.from, qy.to];
    if (qy.service) {
      where.push('"service" = ?');
      params.push(qy.service);
    }
    params.push(qy.limit + 1);
    const cols = kind === 'deploy' ? DEPLOY_COLS : CONFIG_COLS;
    const rows = db.internal(`SELECT ${cols} FROM "${table}" WHERE ${where.join(' AND ')} ORDER BY "ts" ASC, "id" ASC LIMIT ?`, params);
    return rows.map((r) => asChange(kind, r));
  };

  const seriesSet: ReadonlySet<string> = new Set(SERIES);
  const metricEvidence = (id: string): Evidence | null => {
    const m = /^MET-([a-z0-9_]+)-(\d{8}T\d{4})$/.exec(id);
    if (!m || !seriesSet.has(m[1] as string)) return null;
    const series = m[1] as SeriesName;
    const st = m[2] as string;
    const ts = `${st.slice(0, 4)}-${st.slice(4, 6)}-${st.slice(6, 8)}T${st.slice(9, 11)}:${st.slice(11, 13)}:00Z`;
    let ms: number;
    try {
      ms = parseTs(ts);
    } catch {
      return null;
    }
    if (Number.isNaN(ms)) return null;
    const i = (ms - parseTs(DATA_START)) / (METRIC_STEP_MIN * 60_000);
    if (!Number.isInteger(i) || i < 0 || i >= METRIC_POINTS) return null;
    const value = data.metrics[series]?.[i];
    if (value === null || value === undefined) return null;
    // Round trip guards against ids with an impossible date such as 20260230T0000.
    if (metricId(series, tsToMinuteStamp(metricTs(i))) !== id) return null;
    return { id, kind: 'metric', text: renderMetricPoint(series, metricTs(i), value) };
  };

  const store: Store = {
    info() {
      return {
        datasetHash: opts.datasetHash ?? null,
        from: data.meta.start,
        to: data.meta.end,
        services: [...SERVICES],
        series: [...SERIES],
        tables: TABLE_NAMES.map((t) => ({ table: t, columns: allowedColumns(t), rows: (data.tables[t] ?? []).length })),
        counts: { logs: data.logs.length, deploys: data.deploys.length, configChanges: data.configChanges.length, docs: data.docs.length },
      };
    },

    getEvidence(id) {
      switch (kindOfId(id)) {
        case 'log': {
          const r = db.internal(`${LOG_SELECT} WHERE "id" = ?`, [id])[0];
          return r ? { id, kind: 'log', text: asLog(r).text } : null;
        }
        case 'deploy': {
          const r = changeById('deploys', id);
          return r ? { id, kind: 'deploy', text: r.text } : null;
        }
        case 'config': {
          const r = changeById('config_changes', id);
          return r ? { id, kind: 'config', text: r.text } : null;
        }
        case 'metric':
          return metricEvidence(id);
        case 'row': {
          const m = ROW_ID_RE.exec(id);
          const table = m?.[1] as TableName | undefined;
          if (!m || !table || !(table in TABLES)) return null;
          const row = rowsByPk.get(table)?.get(m[2] as string);
          return row ? { id, kind: 'row', text: renderRow(table, row) } : null;
        }
        case 'doc': {
          const p = docById.get(id);
          return p ? { id, kind: 'doc', text: renderDoc(p) } : null;
        }
        default:
          return null;
      }
    },

    searchLogs(qy) {
      const where = ['"ts" >= ?', '"ts" < ?', '"level_rank" >= ?'];
      const params: Array<string | number> = [qy.from, qy.to, LOG_LEVEL_RANK[qy.levelMin]];
      if (qy.service) {
        where.push('"service" = ?');
        params.push(qy.service);
      }
      if (qy.contains) {
        where.push('instr("lc", ?) > 0');
        params.push(asciiLower(qy.contains));
      }
      params.push(qy.limit + 1);
      const dir = qy.order === 'desc' ? 'DESC' : 'ASC';
      const rows = db.internal(`${LOG_SELECT} WHERE ${where.join(' AND ')} ORDER BY "ts" ${dir}, "id" ${dir} LIMIT ?`, params);
      return rows.map(asLog);
    },

    getLogContext(id, before, after, sameService) {
      const at = db.internal(`${LOG_SELECT} WHERE "id" = ?`, [id])[0];
      if (!at) return null;
      const svc = sameService ? ' AND "service" = ?' : '';
      const extra = sameService ? [at.service as string] : [];
      const prev = db.internal(`${LOG_SELECT} WHERE "id" < ?${svc} ORDER BY "id" DESC LIMIT ?`, [id, ...extra, Math.max(0, Math.trunc(before))]);
      const next = db.internal(`${LOG_SELECT} WHERE "id" > ?${svc} ORDER BY "id" ASC LIMIT ?`, [id, ...extra, Math.max(0, Math.trunc(after))]);
      return [...prev.reverse(), at, ...next].map(asLog);
    },

    metricPoints(series, from, to) {
      const values = data.metrics[series] ?? [];
      const start = parseTs(DATA_START);
      const step = METRIC_STEP_MIN * 60_000;
      const first = Math.max(0, Math.ceil((parseTs(from) - start) / step));
      const end = Math.min(values.length, Math.ceil((parseTs(to) - start) / step));
      const out: MetricPoint[] = [];
      for (let i = first; i < end; i++) out.push({ ts: metricTs(i), value: values[i] ?? null });
      return out;
    },

    listChanges(qy) {
      const parts: ChangeItem[] = [];
      if (qy.kind !== 'config') parts.push(...changeRows('deploy', qy));
      if (qy.kind !== 'deploy') parts.push(...changeRows('config', qy));
      parts.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return parts.slice(0, qy.limit + 1);
    },

    execRows(sql, params) {
      return db.all(sql, params);
    },

    searchDocs(qy) {
      return docs.search(qy.query, qy.kind, qy.limit);
    },

    *scannable() {
      for (const l of data.logs) yield { id: l.id, text: renderLog(l) };
      for (const d of data.docs) yield { id: d.id, text: renderDoc(d) };
    },
  };

  function changeById(table: 'deploys' | 'config_changes', id: string): ChangeItem | null {
    const kind = table === 'deploys' ? 'deploy' : 'config';
    const r = db.internal(`SELECT ${kind === 'deploy' ? DEPLOY_COLS : CONFIG_COLS} FROM "${table}" WHERE "id" = ?`, [id])[0];
    return r ? asChange(kind, r) : null;
  }

  return store;
}

export type { Cell };
