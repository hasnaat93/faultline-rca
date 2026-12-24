import type { QueryRowsArgs } from '../contract/schemas';
import { LIMITS } from '../contract/schemas';
import { allowedColumns, TABLES, TABLE_NAMES, type TableName } from '../data/schema';
import { ToolInputError } from './types';

/**
 * Compiles a `query_rows` input into SQL plus bound parameters. One table, no joins or
 * subqueries. Table and column names come only from enums (`TABLES`), values only as bound
 * parameters (including LIMIT and OFFSET). Throws `ToolInputError` with a field-level message for
 * anything it cannot express: unknown or denied columns ("Policy: column drivers.contact_ref is
 * not queryable"), `like` values over 40 characters or with more than 3 wildcards, and so on.
 * The primary key is always selected, first.
 *
 * Result shapes:
 *  - rows:  `SELECT pk, ... FROM t [WHERE ...] ORDER BY ..., pk LIMIT ? OFFSET ?`
 *  - count: `SELECT COUNT(*) AS "count" FROM t [WHERE ...]`
 *  - group: `SELECT col AS "value", COUNT(*) AS "count" FROM t [WHERE ...] GROUP BY col
 *            ORDER BY 2 DESC, 1 ASC LIMIT ?` (at most `LIMITS.query_rows.limitMax` groups)
 *
 * `order_by` and `offset` are rejected (not ignored) together with `count_only` or
 * `group_count_by`, and `limit` is ignored there: a count has one row and a grouping is always
 * the top 15 groups.
 */
export interface CompiledQuery {
  sql: string;
  params: Array<string | number | null>;
  /** Columns in the result, primary key first. */
  columns: string[];
  mode: 'rows' | 'count' | 'group';
}

const L = LIMITS.query_rows;
const IDENT = /^[a-z][a-z0-9_]*$/;
const INPUT_KEYS = new Set(['table', 'columns', 'where', 'order_by', 'limit', 'offset', 'count_only', 'group_count_by']);
const WHERE_KEYS = new Set(['column', 'op', 'value']);
const ORDER_KEYS = new Set(['column', 'dir']);
const COMPARE_OPS: Record<string, string> = { '=': '=', '!=': '!=', '<': '<', '<=': '<=', '>': '>', '>=': '>=' };
const KNOWN_OPS = new Set([...Object.keys(COMPARE_OPS), 'like', 'is_null', 'not_null']);

/** The text shown when a denied column is named anywhere. Shared with `policy.ts`. */
export function deniedColumnMessage(table: string, column: string): string {
  return `Policy: column ${table}.${column} is not queryable`;
}

function bad(field: string | undefined, message: string): never {
  throw new ToolInputError(field, message, 'invalid_input');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function show(v: unknown): string {
  const s = typeof v === 'string' ? v : String(v);
  return JSON.stringify(s.length > 40 ? `${s.slice(0, 40)}...` : s);
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: Set<string>, prefix: string): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) bad(prefix ? `${prefix}.${k}` : k, `Unknown property ${show(k)}`);
  }
}

/** Throws `policy_denied` when `col` is a denied column of `table`; `unknown column` when it is not a column at all. */
function checkColumn(table: TableName, col: unknown, field: string, allowed: string[]): string {
  if (typeof col !== 'string') bad(field, 'Column must be a string');
  if (TABLES[table].denied.includes(col)) {
    throw new ToolInputError(field, deniedColumnMessage(table, col), 'policy_denied');
  }
  if (!allowed.includes(col)) {
    bad(field, `Unknown column ${show(col)} in table ${table}. Allowed columns: ${allowed.join(', ')}`);
  }
  return col;
}

/** First pass: a denied column in any position is refused before any other complaint is made. */
function denyDeniedColumns(table: TableName, input: Record<string, unknown>): void {
  const denied = TABLES[table].denied;
  if (denied.length === 0) return;
  const refuse = (value: unknown, field: string): void => {
    if (typeof value === 'string' && denied.includes(value)) {
      throw new ToolInputError(field, deniedColumnMessage(table, value), 'policy_denied');
    }
  };
  if (Array.isArray(input.columns)) input.columns.forEach((c, i) => refuse(c, `columns[${i}]`));
  if (Array.isArray(input.where)) input.where.forEach((w, i) => isPlainObject(w) && refuse(w.column, `where[${i}].column`));
  if (isPlainObject(input.order_by)) refuse(input.order_by.column, 'order_by.column');
  refuse(input.group_count_by, 'group_count_by');
}

function intIn(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    bad(field, `Must be an integer from ${min} to ${max}`);
  }
  return value;
}

/**
 * The database columns have no declared type, and SQLite never equates the text "61" with the
 * number 61 in such a column, so a mistyped value would silently match nothing. Values are
 * therefore bound as the column's own type: a numeric string becomes a number for a numeric
 * column, a number becomes text for a text column, and anything else is a field-level error.
 */
function bindFor(table: TableName, col: string, value: string | number, field: string): string | number {
  const numeric = TABLES[table].numeric.includes(col);
  if (numeric) {
    if (typeof value === 'number') return value;
    const t = value.trim();
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    bad(field, `Column ${col} is numeric: the value must be a number`);
  }
  return typeof value === 'number' ? String(value) : value;
}

function compileWhere(table: TableName, where: unknown, allowed: string[], params: Array<string | number | null>): string {
  if (where === undefined) return '';
  if (!Array.isArray(where)) bad('where', 'Must be an array of conditions');
  if (where.length > L.maxWhere) bad('where', `At most ${L.maxWhere} conditions`);
  const parts: string[] = [];
  where.forEach((w: unknown, i: number) => {
    const at = `where[${i}]`;
    if (!isPlainObject(w)) bad(at, 'Must be an object with column, op and value');
    rejectUnknownKeys(w, WHERE_KEYS, at);
    const col = checkColumn(table, w.column, `${at}.column`, allowed);
    const op = w.op;
    if (typeof op !== 'string' || !KNOWN_OPS.has(op)) {
      bad(`${at}.op`, `Unknown operator ${show(op)}. Allowed: ${[...KNOWN_OPS].join(', ')}`);
    }
    if (op === 'is_null' || op === 'not_null') {
      if (w.value !== undefined) bad(`${at}.value`, `Operator ${op} takes no value`);
      parts.push(`${col} IS ${op === 'is_null' ? 'NULL' : 'NOT NULL'}`);
      return;
    }
    const value = w.value;
    if (value === undefined || value === null) bad(`${at}.value`, `Operator ${op} needs a value`);
    if (typeof value !== 'string' && typeof value !== 'number') bad(`${at}.value`, 'Value must be a string or a number');
    if (typeof value === 'number' && !Number.isFinite(value)) bad(`${at}.value`, 'Value must be a finite number');
    if (op === 'like') {
      if (typeof value !== 'string') bad(`${at}.value`, 'A like pattern must be a string');
      if (value.length > L.likeMax) bad(`${at}.value`, `A like pattern is at most ${L.likeMax} characters`);
      const wildcards = (value.match(/[%_]/g) ?? []).length;
      if (wildcards > L.likeWildcardsMax) {
        bad(`${at}.value`, `A like pattern has at most ${L.likeWildcardsMax} wildcard characters (% or _)`);
      }
      parts.push(`${col} LIKE ?`);
      params.push(value);
    } else {
      parts.push(`${col} ${COMPARE_OPS[op]} ?`);
      params.push(bindFor(table, col, value, `${at}.value`));
    }
  });
  return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
}

export function compileQuery(input: QueryRowsArgs): CompiledQuery {
  if (!isPlainObject(input)) bad(undefined, 'Input must be an object');
  const raw = input as Record<string, unknown>;
  rejectUnknownKeys(raw, INPUT_KEYS, '');

  const table = raw.table;
  if (typeof table !== 'string' || !(TABLE_NAMES as readonly string[]).includes(table)) {
    bad('table', `Unknown table ${show(table)}. Tables: ${TABLE_NAMES.join(', ')}`);
  }
  const t = table as TableName;
  denyDeniedColumns(t, raw);

  const def = TABLES[t];
  const allowed = allowedColumns(t);
  if (!IDENT.test(t) || !IDENT.test(def.pk) || !allowed.every((c) => IDENT.test(c))) {
    bad('table', 'Table definition has an unsafe identifier'); // unreachable with the shipped schema
  }

  // columns
  const columnsIn = raw.columns;
  if (!Array.isArray(columnsIn) || columnsIn.length === 0) bad('columns', 'Choose at least one column');
  if (columnsIn.length > L.columnsMax) bad('columns', `At most ${L.columnsMax} columns`);
  const picked: string[] = [def.pk];
  columnsIn.forEach((c: unknown, i: number) => {
    const col = checkColumn(t, c, `columns[${i}]`, allowed);
    if (!picked.includes(col)) picked.push(col);
  });

  const countOnly = raw.count_only;
  if (countOnly !== undefined && typeof countOnly !== 'boolean') bad('count_only', 'Must be true or false');
  const groupBy = raw.group_count_by;
  let groupCol: string | undefined;
  if (groupBy !== undefined) groupCol = checkColumn(t, groupBy, 'group_count_by', allowed);
  if (countOnly === true && groupCol !== undefined) bad('group_count_by', 'Use either count_only or group_count_by, not both');

  const params: Array<string | number | null> = [];
  const whereSql = compileWhere(t, raw.where, allowed, params);

  // order_by
  let orderCol: string | undefined;
  let orderDir: 'ASC' | 'DESC' = 'ASC';
  if (raw.order_by !== undefined) {
    if (!isPlainObject(raw.order_by)) bad('order_by', 'Must be an object with column and dir');
    rejectUnknownKeys(raw.order_by, ORDER_KEYS, 'order_by');
    orderCol = checkColumn(t, raw.order_by.column, 'order_by.column', allowed);
    const dir = raw.order_by.dir ?? 'asc';
    if (dir !== 'asc' && dir !== 'desc') bad('order_by.dir', 'Must be asc or desc');
    orderDir = dir === 'desc' ? 'DESC' : 'ASC';
  }

  const offsetIn = raw.offset ?? 0;
  const offset = intIn(offsetIn, 0, L.offsetMax, 'offset');

  if (countOnly === true || groupCol !== undefined) {
    if (orderCol !== undefined) bad('order_by', 'order_by cannot be combined with count_only or group_count_by');
    if (offset !== 0) bad('offset', 'offset cannot be combined with count_only or group_count_by');
    if (countOnly === true) {
      return { sql: `SELECT COUNT(*) AS "count" FROM ${t}${whereSql}`, params, columns: ['count'], mode: 'count' };
    }
    params.push(L.limitMax);
    return {
      sql: `SELECT ${groupCol} AS "value", COUNT(*) AS "count" FROM ${t}${whereSql} GROUP BY ${groupCol} ORDER BY 2 DESC, 1 ASC LIMIT ?`,
      params,
      columns: ['value', 'count'],
      mode: 'group',
    };
  }

  const limit = intIn(raw.limit ?? L.limitDefault, 1, L.limitMax, 'limit');
  const orderSql =
    orderCol === undefined || orderCol === def.pk
      ? `${def.pk} ${orderCol === undefined ? 'ASC' : orderDir}`
      : `${orderCol} ${orderDir}, ${def.pk} ASC`;
  params.push(limit, offset);
  return {
    sql: `SELECT ${picked.join(', ')} FROM ${t}${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
    params,
    columns: picked,
    mode: 'rows',
  };
}
