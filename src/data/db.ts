import { DatabaseSync, constants as SQLITE, type StatementSync } from 'node:sqlite';
import { renderLog } from './render';
import { allowedColumns, LOG_LEVEL_RANK, TABLE_NAMES, TABLES } from './schema';
import type { Cell, Dataset, Row } from './schema';

/**
 * The ONLY module that imports `node:sqlite`. If the module is missing on Vercel's runtime, this
 * file is swapped for a `sql.js` version with the same exports and nothing else changes.
 *
 * What the database holds
 *   logs, deploys, config_changes   internal tables, read by the store's own fixed queries only
 *   the ten TABLES                  readable through `all()` (the path `execRows` uses)
 *   Denied columns (`TABLES[t].denied`) are never loaded. No query can reach them because they
 *   are not in the database at all. The authorizer would refuse them anyway.
 *
 * Two layers stop unsafe SQL (the verified facts in docs/plan.md section 0: `query_only` did not
 * block ATTACH, and node:sqlite has no way to interrupt a query, so a 3-way join never ends):
 *   1. A text guard (`guardUserSql`): one SELECT, no JOIN, no comma join, no CTE, no compound
 *      select, no comments, no semicolons inside. It exists because the authorizer cannot see a
 *      self-join, and a self-join is what can hang a query.
 *   2. The authorizer (`setAuthorizer`), which sees what SQLite itself is about to do and allows
 *      only SELECT, reads of allowed columns of ONE table, and a short list of functions.
 */
export interface ReadOnlyDb {
  /** Runs a SELECT with bound parameters under the authorizer. Throws `StoreQueryError`. */
  all(sql: string, params: ReadonlyArray<string | number | null>): Row[];
}

/** What `openDb` returns: the restricted path for callers plus the store's own fixed queries. */
export interface StoreDb extends ReadOnlyDb {
  /** Column names of every table as created, captured before the authorizer was installed. */
  readonly schema: Readonly<Record<string, readonly string[]>>;
  /**
   * For `store.ts` only: fixed SQL written in this repo, may read the internal tables. Statements
   * are cached by their text. Never pass text that came from a model or a visitor.
   */
  internal(sql: string, params: ReadonlyArray<string | number | null>): Row[];
}

/** Raised for any statement the database layer refuses or cannot run. */
export class StoreQueryError extends Error {
  readonly reason: 'denied' | 'sql_error';
  constructor(reason: 'denied' | 'sql_error', message: string) {
    super(message);
    this.name = 'StoreQueryError';
    this.reason = reason;
  }
}

export interface OpenDbOptions {
  /**
   * Test hook. `false` turns the text guard off so a test can prove the authorizer alone refuses
   * writes, ATTACH, PRAGMA, recursive CTEs, extensions and unlisted functions. Production code
   * never passes it.
   */
  textGuard?: boolean;
}

/** Functions a query may call (lower case). Everything else is denied. */
export const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set([
  'count',
  'lower',
  'upper',
  'instr',
  'like',
  'length',
  'min',
  'max',
  'coalesce',
  'abs',
  'sum',
  'avg',
  'round',
  'substr',
  'trim',
  'ltrim',
  'rtrim',
  'ifnull',
  'nullif',
]);

/** Functions the store's own fixed queries use. */
const INTERNAL_FUNCTIONS: ReadonlySet<string> = new Set(['count', 'instr', 'min', 'max', 'coalesce']);

export const LOG_COLUMNS = ['id', 'ts', 'service', 'level', 'level_rank', 'host', 'body', 'lc'] as const;
export const DEPLOY_COLUMNS = ['id', 'ts', 'service', 'version', 'summary'] as const;
export const CONFIG_COLUMNS = ['id', 'ts', 'service', 'key', 'old', 'new', 'actor', 'ticket'] as const;

/** Lower-cases ASCII letters only, exactly like SQLite's `lower()`. */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

const q = (ident: string): string => `"${ident}"`;

function createSchema(db: DatabaseSync): void {
  const stmts: string[] = [];
  const table = (name: string, cols: readonly string[], pk: string): void => {
    // Columns have no declared type, so values keep the storage class they were bound with.
    stmts.push(`CREATE TABLE ${q(name)} (${cols.map((c) => (c === pk ? `${q(c)} PRIMARY KEY` : q(c))).join(', ')})`);
  };
  table('logs', LOG_COLUMNS, 'id');
  table('deploys', DEPLOY_COLUMNS, 'id');
  table('config_changes', CONFIG_COLUMNS, 'id');
  for (const t of ['logs', 'deploys', 'config_changes']) {
    stmts.push(`CREATE INDEX ${q(`${t}_ts`)} ON ${q(t)} ("ts")`);
    stmts.push(`CREATE INDEX ${q(`${t}_service_ts`)} ON ${q(t)} ("service", "ts")`);
  }
  for (const t of TABLE_NAMES) table(t, allowedColumns(t), TABLES[t].pk);
  db.exec(stmts.join(';\n'));
}

/**
 * node:sqlite binds every JS number as a double, so 1004 would be stored as 1004.0 and `LIKE`,
 * `length` and `instr` would see six characters. Whole numbers are bound as BigInt so they are
 * stored as INTEGER (reads give back plain numbers).
 */
function bindable(v: Cell): string | number | bigint | null {
  return typeof v === 'number' && Number.isSafeInteger(v) ? BigInt(v) : v;
}

function bulkInsert(db: DatabaseSync, table: string, cols: readonly string[], rows: Iterable<ReadonlyArray<Cell>>): void {
  const stmt = db.prepare(`INSERT INTO ${q(table)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
  for (const r of rows) stmt.run(...r.map(bindable));
}

function load(db: DatabaseSync, dataset: Dataset): void {
  db.exec('BEGIN');
  try {
    const stmt = db.prepare(`INSERT INTO "logs" (${LOG_COLUMNS.map(q).join(', ')}) VALUES (${LOG_COLUMNS.map(() => '?').join(', ')})`);
    for (const l of dataset.logs) {
      stmt.run(l.id, l.ts, l.service, l.level, BigInt(LOG_LEVEL_RANK[l.level]), l.host, l.text, asciiLower(renderLog(l)));
    }
    bulkInsert(
      db,
      'deploys',
      DEPLOY_COLUMNS,
      dataset.deploys.map((d) => [d.id, d.ts, d.service, d.version, d.summary]),
    );
    bulkInsert(
      db,
      'config_changes',
      CONFIG_COLUMNS,
      dataset.configChanges.map((c) => [c.id, c.ts, c.service, c.key, c.old, c.new, c.actor, c.ticket]),
    );
    for (const t of TABLE_NAMES) {
      const cols = allowedColumns(t); // denied columns are dropped here and never reach SQLite
      bulkInsert(
        db,
        t,
        cols,
        (dataset.tables[t] ?? []).map((row) => cols.map((c) => (row[c] === undefined ? null : (row[c] as Cell)))),
      );
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---- text guard ----------------------------------------------------------------------------

/** Replaces quoted strings and quoted identifiers by placeholders so keyword checks cannot be fooled. */
function stripQuoted(sql: string): string {
  // One left-to-right pass: whichever quote opens first wins, so a `'` inside a quoted identifier
  // cannot pair with a later string literal.
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/g, (m) => (m.startsWith("'") ? "''" : '"x"'));
}

/**
 * SQLite compiles only the first statement and silently ignores the rest. A second statement
 * would never run, but a caller must not believe it did, so more than one is an error. Always on.
 */
function singleStatement(sql: string): string {
  let body = stripQuoted(sql).trim();
  if (body.endsWith(';')) body = body.slice(0, -1).trimEnd();
  if (body.includes(';')) throw new StoreQueryError('denied', 'SQL refused: only one statement is allowed');
  return body;
}

/** The authorizer does not report every subselect (an `IN (SELECT ...)` is one SELECT event), so count them here. */
const SELECT_WORD = /\bselect\b/gi;

const FORBIDDEN_WORDS = /\b(join|natural|with|union|intersect|except|window|returning)\b/i;

/**
 * Cheap checks that run before SQLite sees the text. Throws `StoreQueryError('denied')`.
 * The authorizer remains the real boundary; this closes what it cannot see (self-joins) and
 * gives clearer errors.
 */
export function guardUserSql(sql: string): void {
  const deny = (why: string): never => {
    throw new StoreQueryError('denied', `SQL refused: ${why}`);
  };
  const body = singleStatement(sql);
  if (/--|\/\*/.test(body)) deny('comments are not allowed');
  if (!/^select\b/i.test(body)) deny('only SELECT is allowed');
  if ((body.match(SELECT_WORD) ?? []).length > 1) deny('subqueries are not allowed');
  const word = FORBIDDEN_WORDS.exec(body);
  if (word) deny(`${(word[1] as string).toUpperCase()} is not allowed`);
  const from = /\bfrom\b([\s\S]*?)(?=\bwhere\b|\bgroup\b|\border\b|\blimit\b|\bhaving\b|$)/i.exec(body);
  if (from) {
    const clause = (from[1] as string).trim();
    if (clause.includes(',')) deny('one table only, joins are not allowed');
    if (!/^"?[A-Za-z_]\w*"?(\s+(as\s+)?"?[A-Za-z_]\w*"?)?$/i.test(clause)) deny('FROM must name exactly one table');
  }
}

// ---- authorizer ----------------------------------------------------------------------------

interface AuthState {
  mode: 'user' | 'internal';
  selects: number;
  table: string | null;
}

const USER_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map(TABLE_NAMES.map((t) => [t, new Set(allowedColumns(t))]));
const INTERNAL_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  ...USER_COLUMNS,
  ['logs', new Set<string>(LOG_COLUMNS)],
  ['deploys', new Set<string>(DEPLOY_COLUMNS)],
  ['config_changes', new Set<string>(CONFIG_COLUMNS)],
]);

function makeAuthorizer(state: AuthState) {
  const OK = SQLITE.SQLITE_OK;
  const DENY = SQLITE.SQLITE_DENY;
  return (code: number, arg1: string | null, arg2: string | null, dbName: string | null): number => {
    const user = state.mode === 'user';
    switch (code) {
      case SQLITE.SQLITE_SELECT:
        state.selects += 1;
        // A user statement is one flat SELECT: no subselect, compound select or CTE body.
        return user && state.selects > 1 ? DENY : OK;
      case SQLITE.SQLITE_READ: {
        // `dbName` is null when a statement reads a table without naming a column (`count(*)`).
        if ((dbName !== null && dbName !== 'main') || typeof arg1 !== 'string') return DENY;
        const cols = (user ? USER_COLUMNS : INTERNAL_COLUMNS).get(arg1);
        if (!cols) return DENY;
        if (user) {
          // A second table in one statement is a join or a subquery over another table.
          if (state.table !== null && state.table !== arg1) return DENY;
          state.table = arg1;
        }
        // `count(*)` reads the table with an empty column name.
        if (arg2 === '' || arg2 === null) return OK;
        return cols.has(arg2) ? OK : DENY;
      }
      case SQLITE.SQLITE_FUNCTION:
        return (user ? ALLOWED_FUNCTIONS : INTERNAL_FUNCTIONS).has(String(arg2).toLowerCase()) ? OK : DENY;
      default:
        // INSERT, UPDATE, DELETE, every CREATE/DROP/ALTER, ATTACH, DETACH, PRAGMA, TRANSACTION,
        // SAVEPOINT, REINDEX, ANALYZE, VTABLE, RECURSIVE and anything SQLite adds later.
        return DENY;
    }
  };
}

function toPlain(rows: unknown[]): Row[] {
  // node:sqlite returns objects with a null prototype.
  return rows.map((r) => ({ ...(r as Row) }));
}

/** Creates the in-memory database from a dataset and installs the authorizer. */
export function openDb(dataset: Dataset, options: OpenDbOptions = {}): StoreDb {
  const guard = options.textGuard !== false;
  const db = new DatabaseSync(':memory:', { allowExtension: false });
  createSchema(db);
  load(db, dataset);
  const schema: Record<string, readonly string[]> = {};
  for (const t of [...TABLE_NAMES, 'logs', 'deploys', 'config_changes']) {
    schema[t] = db.prepare(`PRAGMA table_info(${q(t)})`).all().map((c) => (c as { name: string }).name);
  }
  db.exec('PRAGMA query_only = 1');
  const state: AuthState = { mode: 'user', selects: 0, table: null };
  db.setAuthorizer(makeAuthorizer(state));

  const cache = new Map<string, StatementSync>();

  // SQLite may re-compile a statement while it runs (a changed bound parameter can alter the
  // plan), and it asks the authorizer again. The state must therefore be right for the statement
  // being run, not only for the one prepared last.
  function arm(mode: AuthState['mode']): void {
    state.mode = mode;
    state.selects = 0;
    state.table = null;
  }

  function prepare(sql: string, mode: AuthState['mode']): StatementSync {
    arm(mode);
    try {
      return db.prepare(sql);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new StoreQueryError(/not authorized|is prohibited/i.test(msg) ? 'denied' : 'sql_error', `SQL refused: ${msg}`);
    }
  }

  function run(stmt: StatementSync, mode: AuthState['mode'], params: ReadonlyArray<string | number | null>): Row[] {
    arm(mode);
    try {
      return toPlain(stmt.all(...params));
    } catch (e) {
      throw new StoreQueryError('sql_error', `SQL failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return {
    schema,
    all(sql, params) {
      singleStatement(sql);
      if (guard) guardUserSql(sql);
      return run(prepare(sql, 'user'), 'user', params);
    },
    internal(sql, params) {
      let stmt = cache.get(sql);
      if (!stmt) {
        stmt = prepare(sql, 'internal');
        cache.set(sql, stmt);
      }
      return run(stmt, 'internal', params);
    },
  };
}
