import type { ZodIssue } from 'zod';
import {
  GetLogContextInput,
  GetMetricInput,
  LIMITS,
  ListChangesInput,
  QueryRowsInput,
  SearchDocsInput,
  SearchLogsInput,
  WhereOps,
} from '@/contract/schemas';
import { DOC_KINDS, LOG_LEVELS, SERIES, SERVICES, TABLES, TABLE_NAMES, allowedColumns, type TableName } from '@/data/schema';
import { kindOfId } from '@/evidence/ids';
import type { EvidenceKind } from '@/evidence/kinds';
import { formatTs, parseTs } from '@/util/time';

/**
 * Pure helpers of the workbench: form state to tool request (with field-level messages written
 * from the same Zod schemas the agent's tools use), server error to field, the continue control
 * for a truncated result, and a plain reading of a result. No React and no fetch here, so the
 * unit tests import this file directly.
 */

export const TOOL_NAMES = ['query_rows', 'search_logs', 'get_log_context', 'get_metric', 'list_changes', 'search_docs'] as const;
export type WorkbenchTool = (typeof TOOL_NAMES)[number];

export const TAB_IDS = ['rows', 'logs', 'metrics', 'changes', 'docs'] as const;
export type TabId = (typeof TAB_IDS)[number];
export const TAB_TITLES: Record<TabId, string> = { rows: 'Rows', logs: 'Logs', metrics: 'Metrics', changes: 'Changes', docs: 'Docs' };

/** Where `get_log_context` has its own form inside the Logs tab. */
export type LogsMode = 'search' | 'context';

export const WHERE_OPS = WhereOps;
export type WhereOp = (typeof WhereOps)[number];

export interface WhereRow {
  column: string;
  op: WhereOp;
  value: string;
}
export type RowsMode = 'rows' | 'count' | 'group';

export interface RowsForm {
  tool: 'query_rows';
  table: TableName;
  columns: string[];
  where: WhereRow[];
  mode: RowsMode;
  orderColumn: string;
  orderDir: 'asc' | 'desc';
  groupColumn: string;
  limit: string;
  offset: string;
}
export interface SearchLogsForm {
  tool: 'search_logs';
  service: string;
  level_min: (typeof LOG_LEVELS)[number];
  contains: string;
  from: string;
  to: string;
  limit: string;
  order: 'asc' | 'desc';
}
export interface LogContextForm {
  tool: 'get_log_context';
  id: string;
  before: string;
  after: string;
  same_service: boolean;
}
export interface MetricForm {
  tool: 'get_metric';
  series: (typeof SERIES)[number];
  from: string;
  to: string;
  step: '5m' | '15m' | '60m';
}
export interface ChangesForm {
  tool: 'list_changes';
  from: string;
  to: string;
  service: string;
  kind: '' | 'deploy' | 'config';
  limit: string;
}
export interface DocsForm {
  tool: 'search_docs';
  query: string;
  kind: string;
  limit: string;
}
export type ToolForm = RowsForm | SearchLogsForm | LogContextForm | MetricForm | ChangesForm | DocsForm;

export const MAX_WHERE = LIMITS.query_rows.maxWhere;

/** The day of the first planted incident, so every tab opens on a real example. */
const DAY = '2026-03-14';

export function defaultForm(tool: WorkbenchTool): ToolForm {
  switch (tool) {
    case 'query_rows':
      return {
        tool,
        table: 'zone_audit',
        columns: allowedColumns('zone_audit'),
        where: [{ column: 'zone_id', op: '=', value: 'Z3' }],
        mode: 'rows',
        orderColumn: 'ts',
        orderDir: 'asc',
        groupColumn: '',
        limit: '10',
        offset: '0',
      };
    case 'search_logs':
      return { tool, service: 'inventory-sync', level_min: 'WARN', contains: 'timeout', from: `${DAY}T06:00:00Z`, to: `${DAY}T06:30:00Z`, limit: '10', order: 'asc' };
    case 'get_log_context':
      return { tool, id: '', before: '3', after: '3', same_service: true };
    case 'get_metric':
      return { tool, series: 'slots_offered_z3', from: `${DAY}T06:00:00Z`, to: `${DAY}T08:50:00Z`, step: '15m' };
    case 'list_changes':
      return { tool, from: `${DAY}T00:00:00Z`, to: `${DAY}T12:00:00Z`, service: '', kind: '', limit: '20' };
    case 'search_docs':
      return { tool, query: 'capacity profile', kind: '', limit: '3' };
  }
}

/** Columns the table form may offer: denied columns are not in the list. */
export function columnsFor(table: TableName): string[] {
  return allowedColumns(table);
}

/** The form after the table changed: columns, filters and ordering that do not exist on the new table are dropped. */
export function withTable(form: RowsForm, table: TableName): RowsForm {
  const allowed = new Set(allowedColumns(table));
  const kept = form.columns.filter((c) => allowed.has(c));
  return {
    ...form,
    table,
    columns: kept.length > 0 ? kept : allowedColumns(table).slice(0, 4),
    where: form.where.filter((w) => w.column === '' || allowed.has(w.column)),
    orderColumn: allowed.has(form.orderColumn) ? form.orderColumn : '',
    groupColumn: allowed.has(form.groupColumn) ? form.groupColumn : '',
    offset: '0',
  };
}

// ---- form to request ----

export type FieldErrors = Record<string, string>;
export type BuildResult =
  | { ok: true; tool: WorkbenchTool; request: Record<string, unknown> }
  | { ok: false; tool: WorkbenchTool; errors: FieldErrors };

/** `where[0].column`, as the server names fields. */
export function pathToField(path: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const p of path) out += typeof p === 'number' ? `[${p}]` : out ? `.${String(p)}` : String(p);
  return out;
}

/** `columns[2]` is one control (the checkbox list): its message sits on `columns`. */
export function normalizeField(field: string): string {
  return field.replace(/^columns\[\d+\]$/, 'columns');
}

function issuesToErrors(issues: readonly ZodIssue[], errors: FieldErrors): void {
  for (const issue of issues) {
    const field = normalizeField(pathToField(issue.path));
    const key = field === '' ? '_form' : field;
    if (errors[key] === undefined) errors[key] = issue.code === 'unrecognized_keys' ? 'unknown property' : issue.message;
  }
}

type NumberResult = { value: number | undefined };

/** Empty is "not given" (the tool's default applies); anything else must be a whole number. */
function intOrUndefined(text: string, field: string, errors: FieldErrors): NumberResult {
  const t = text.trim();
  if (t === '') return { value: undefined };
  if (!/^-?\d+$/.test(t)) {
    errors[field] = 'must be a whole number';
    return { value: undefined };
  }
  return { value: Number(t) };
}

function setIfNonEmpty(target: Record<string, unknown>, key: string, value: string): void {
  const t = value.trim();
  if (t !== '') target[key] = t;
}

/** A time that is well formed but not on the calendar (the schema checks only the shape). */
function calendarError(value: string): string | null {
  const ms = parseTs(value);
  if (Number.isNaN(ms) || formatTs(ms) !== value) return `not a real calendar time: ${value}`;
  return null;
}

/**
 * Window rules the tool handlers enforce with a field-level message: both times exist, `to` is
 * after `from`, and the window is within the tool's maximum. Written here from `LIMITS` so the
 * message appears before the request is sent; the server stays the authority.
 */
function checkWindow(from: string, to: string, maxMs: number | undefined, maxLabel: string, errors: FieldErrors): void {
  if (errors.from || errors.to) return;
  const f = calendarError(from);
  const t = calendarError(to);
  if (f) errors.from = f;
  if (t) errors.to = t;
  if (f || t) return;
  const fromMs = parseTs(from);
  const toMs = parseTs(to);
  if (toMs <= fromMs) errors.to = 'to must be after from';
  else if (maxMs !== undefined && toMs - fromMs > maxMs) {
    errors.to = `the window is longer than ${maxLabel}; use to <= ${formatTs(fromMs + maxMs)} or a later from`;
  }
}

function buildRows(form: RowsForm, errors: FieldErrors): { request: Record<string, unknown>; whereAt: number[] } {
  const request: Record<string, unknown> = { table: form.table, columns: [...form.columns] };
  if (form.columns.length === 0 && form.mode === 'rows') errors.columns = 'choose at least one column';
  if (form.columns.length === 0 && form.mode !== 'rows') request.columns = [TABLES[form.table].pk];

  const numeric = new Set<string>(TABLES[form.table].numeric);
  const where: Array<Record<string, unknown>> = [];
  /** Form row of each clause in the request: blank rows are left out, so the indexes differ. */
  const whereAt: number[] = [];
  form.where.forEach((w, i) => {
    const column = w.column.trim();
    const value = w.value.trim();
    if (column === '' && value === '') return;
    if (column === '') {
      errors[`where[${i}].column`] = 'choose a column';
      return;
    }
    const clause: Record<string, unknown> = { column, op: w.op };
    if (w.op === 'is_null' || w.op === 'not_null') {
      where.push(clause);
      whereAt.push(i);
      return;
    }
    if (value === '') {
      errors[`where[${i}].value`] = `operator ${w.op} needs a value`;
      return;
    }
    clause.value = numeric.has(column) && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : w.value;
    where.push(clause);
    whereAt.push(i);
  });
  if (where.length > 0) request.where = where;

  if (form.mode === 'count') request.count_only = true;
  if (form.mode === 'group') {
    if (form.groupColumn.trim() === '') errors.group_count_by = 'choose the column to count by';
    else request.group_count_by = form.groupColumn.trim();
  }
  if (form.mode === 'rows') {
    if (form.orderColumn.trim() !== '') request.order_by = { column: form.orderColumn.trim(), dir: form.orderDir };
    const limit = intOrUndefined(form.limit, 'limit', errors);
    if (limit.value !== undefined) request.limit = limit.value;
    const offset = intOrUndefined(form.offset, 'offset', errors);
    if (offset.value !== undefined && offset.value !== 0) request.offset = offset.value;
  }
  return { request, whereAt };
}

/** Builds the request the agent would send and checks it with the tool's own Zod schema. */
export function buildRequest(form: ToolForm): BuildResult {
  const errors: FieldErrors = {};
  let request: Record<string, unknown>;
  let whereAt: number[] = [];
  let schema: { safeParse(v: unknown): { success: boolean; error?: { issues: ZodIssue[] } } };

  switch (form.tool) {
    case 'query_rows':
      ({ request, whereAt } = buildRows(form, errors));
      schema = QueryRowsInput;
      break;
    case 'search_logs': {
      request = { from: form.from.trim(), to: form.to.trim(), level_min: form.level_min, order: form.order };
      setIfNonEmpty(request, 'service', form.service);
      setIfNonEmpty(request, 'contains', form.contains);
      const limit = intOrUndefined(form.limit, 'limit', errors);
      if (limit.value !== undefined) request.limit = limit.value;
      schema = SearchLogsInput;
      break;
    }
    case 'get_log_context': {
      request = { id: form.id.trim(), same_service: form.same_service };
      const before = intOrUndefined(form.before, 'before', errors);
      if (before.value !== undefined) request.before = before.value;
      const after = intOrUndefined(form.after, 'after', errors);
      if (after.value !== undefined) request.after = after.value;
      schema = GetLogContextInput;
      break;
    }
    case 'get_metric':
      request = { series: form.series, from: form.from.trim(), to: form.to.trim(), step: form.step };
      schema = GetMetricInput;
      break;
    case 'list_changes': {
      request = { from: form.from.trim(), to: form.to.trim() };
      setIfNonEmpty(request, 'service', form.service);
      setIfNonEmpty(request, 'kind', form.kind);
      const limit = intOrUndefined(form.limit, 'limit', errors);
      if (limit.value !== undefined) request.limit = limit.value;
      schema = ListChangesInput;
      break;
    }
    case 'search_docs': {
      request = { query: form.query.trim() };
      setIfNonEmpty(request, 'kind', form.kind);
      const limit = intOrUndefined(form.limit, 'limit', errors);
      if (limit.value !== undefined) request.limit = limit.value;
      schema = SearchDocsInput;
      break;
    }
  }

  // Numbers that failed to parse were never put in the request; the schema would call them missing, not malformed.
  const parsed = schema.safeParse(request);
  if (!parsed.success && parsed.error) {
    const own = { ...errors };
    const zodErrors: FieldErrors = {};
    issuesToErrors(parsed.error.issues, zodErrors);
    for (const key of Object.keys(zodErrors)) {
      const m = /^where\[(\d+)\](.*)$/.exec(key);
      if (!m) continue;
      const mapped = `where[${whereAt[Number(m[1])] ?? Number(m[1])}]${m[2]}`;
      zodErrors[mapped] = zodErrors[key]!;
      if (mapped !== key) delete zodErrors[key];
    }
    for (const [k, v] of Object.entries(zodErrors)) if (own[k] === undefined) errors[k] = v;
  }

  if (form.tool === 'search_logs') checkWindow(form.from.trim(), form.to.trim(), LIMITS.search_logs.maxWindowMs, '6 hours', errors);
  if (form.tool === 'list_changes') checkWindow(form.from.trim(), form.to.trim(), LIMITS.list_changes.maxWindowMs, '48 hours', errors);
  if (form.tool === 'get_metric') checkWindow(form.from.trim(), form.to.trim(), undefined, '', errors);

  return Object.keys(errors).length > 0 ? { ok: false, tool: form.tool, errors } : { ok: true, tool: form.tool, request };
}

/** What the "Request as the agent would send it" block shows: an MCP `tools/call` payload. The POST body is `arguments`. */
export function requestJson(tool: WorkbenchTool, request: Record<string, unknown>): string {
  return JSON.stringify({ name: tool, arguments: request }, null, 2);
}

// ---- server errors ----

/** Field keys the form of this tool renders a message under. */
export function fieldKeys(form: ToolForm): string[] {
  switch (form.tool) {
    case 'query_rows': {
      const keys = ['table', 'columns', 'order_by.column', 'order_by.dir', 'group_count_by', 'limit', 'offset'];
      form.where.forEach((_, i) => keys.push(`where[${i}].column`, `where[${i}].op`, `where[${i}].value`));
      return keys;
    }
    case 'search_logs':
      return ['service', 'level_min', 'contains', 'from', 'to', 'limit', 'order'];
    case 'get_log_context':
      return ['id', 'before', 'after', 'same_service'];
    case 'get_metric':
      return ['series', 'from', 'to', 'step'];
    case 'list_changes':
      return ['from', 'to', 'service', 'kind', 'limit'];
    case 'search_docs':
      return ['query', 'kind', 'limit'];
  }
}

export interface PlacedError {
  /** Field the message belongs under, or null when the form has no control for it. */
  field: string | null;
  message: string;
}

/** Puts a server error under its field when the form has one; otherwise it is shown above the form. */
export function placeServerError(form: ToolForm, error: { message: string; field?: string }): PlacedError {
  if (error.field === undefined) return { field: null, message: error.message };
  const field = normalizeField(error.field);
  return { field: fieldKeys(form).includes(field) ? field : null, message: error.message };
}

/** The server prefixes a message with its field ("where[0].value: ..."); under the field the prefix is noise. */
export function stripFieldPrefix(message: string, field: string | undefined): string {
  if (field === undefined) return message;
  return message.startsWith(`${field}: `) ? message.slice(field.length + 2) : message;
}

// ---- results ----

export interface ResultItem {
  id: string;
  kind: EvidenceKind | null;
  text: string;
  flagged: boolean;
}
export interface ResultView {
  items: ResultItem[];
  /** `query_rows` count_only. */
  count?: number;
  groups?: Array<{ value: string | number | null; count: number }>;
  /** `get_metric` compact points and stats (not citable). */
  points?: Array<[string, number | null]>;
  /** `YYYY-MM` the day in each point refers to. */
  ym?: string;
  stats?: { min: number | null; max: number | null; first: number | null; last: number | null };
  truncated: boolean;
  nextFrom?: string;
  note?: string;
  untrusted: boolean;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toItems(list: unknown): ResultItem[] {
  if (!Array.isArray(list)) return [];
  const out: ResultItem[] = [];
  for (const raw of list) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.text !== 'string') continue;
    out.push({ id: raw.id, kind: kindOfId(raw.id), text: raw.text, flagged: Array.isArray(raw.scan) && raw.scan.length > 0 });
  }
  return out;
}

/** Reads any evidence tool result into one shape. Items come from `rows`, `items` or `citable`. */
export function toResultView(body: Record<string, unknown>): ResultView {
  const view: ResultView = {
    items: toItems(body.rows ?? body.items ?? body.citable),
    truncated: body.truncated === true,
    untrusted: body.untrusted === true,
  };
  if (typeof body.count === 'number') view.count = body.count;
  if (Array.isArray(body.groups)) {
    view.groups = body.groups.flatMap((g) =>
      isRecord(g) && typeof g.count === 'number' && (g.value === null || typeof g.value === 'string' || typeof g.value === 'number')
        ? [{ value: g.value, count: g.count }]
        : [],
    );
  }
  if (Array.isArray(body.points)) view.points = body.points as Array<[string, number | null]>;
  if (typeof body.ym === 'string') view.ym = body.ym;
  if (isRecord(body.stats)) view.stats = body.stats as ResultView['stats'];
  if (typeof body.next_from === 'string') view.nextFrom = body.next_from;
  if (typeof body.note === 'string') view.note = body.note;
  return view;
}

export function isEmptyResult(view: ResultView): boolean {
  return view.items.length === 0 && view.count === undefined && (view.groups?.length ?? 0) === 0 && (view.points?.length ?? 0) === 0;
}

/** The form that continues a truncated result, or null when the result has no usable cursor. */
export function continueForm(form: ToolForm, view: ResultView): ToolForm | null {
  if (!view.truncated || view.nextFrom === undefined) return null;
  const next = view.nextFrom;
  switch (form.tool) {
    case 'query_rows':
      return form.mode === 'rows' && /^\d+$/.test(next) ? { ...form, offset: next } : null;
    case 'search_logs':
      return form.order === 'desc' ? { ...form, to: next } : { ...form, from: next };
    case 'list_changes':
      return { ...form, from: next };
    case 'get_log_context':
      return { ...form, id: next, before: '0' };
    case 'get_metric':
    case 'search_docs':
      return null;
  }
}

/** Short "name = value" lines for the active request, shown under an empty result. */
export function describeFilters(request: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(request)) {
    if (key === 'columns' || key === 'limit' || key === 'offset') continue;
    if (key === 'where' && Array.isArray(value)) {
      for (const w of value) {
        if (!isRecord(w)) continue;
        out.push(w.value === undefined ? `${String(w.column)} ${String(w.op)}` : `${String(w.column)} ${String(w.op)} ${String(w.value)}`);
      }
    } else if (key === 'order_by' && isRecord(value)) {
      out.push(`order by ${String(value.column)} ${String(value.dir)}`);
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out.push(`${key} = ${String(value)}`);
    }
  }
  return out;
}

export const EMPTY_TEXT: Record<WorkbenchTool, string> = {
  query_rows: 'No rows match. Try removing a filter.',
  search_logs: 'No log lines match. Try a wider window, a lower level or fewer words.',
  get_log_context: 'No lines came back.',
  get_metric: 'No points in this window.',
  list_changes: 'No changes in this window. Try a wider window or remove a filter.',
  search_docs: 'No paragraphs match. Try other words or remove the kind filter.',
};

export const TRUNCATED_TEXT = 'Output capped at 6,000 characters; use next_from to continue.';

/** The compact point list as readable rows: `["14T0605", 2410]` with `ym` "2026-03" is "2026-03-14 06:05". */
export function formatPoint(point: [string, number | null], ym: string): { time: string; value: string } {
  const m = /^(\d{2})T(\d{2})(\d{2})$/.exec(point[0]);
  const time = m ? `${ym}-${m[1]} ${m[2]}:${m[3]}` : point[0];
  return { time, value: point[1] === null ? 'no data' : String(point[1]) };
}

export const SERVICE_OPTIONS: readonly string[] = SERVICES;
export const LEVEL_OPTIONS = LOG_LEVELS;
export const SERIES_OPTIONS = SERIES;
export const DOC_KIND_OPTIONS = DOC_KINDS;
export const TABLE_OPTIONS = TABLE_NAMES;
