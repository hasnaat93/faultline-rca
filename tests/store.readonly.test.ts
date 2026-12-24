import { describe, expect, it } from 'vitest';
import { ALLOWED_FUNCTIONS, openDb, StoreQueryError } from '@/data/db';
import type { StoreDb } from '@/data/db';
import { createStore } from '@/data/store';
import { TABLES, TABLE_NAMES, allowedColumns } from '@/data/schema';
import { makeMiniDataset } from './helpers/mini-dataset';

/**
 * AC3: the store is read-only. Every case is run twice:
 *   - through `createStore().execRows` (text guard plus authorizer, what the tools use), and
 *   - through `openDb(..., { textGuard: false })`, so the AUTHORIZER alone must refuse it.
 * All of them must fail at the database layer with `StoreQueryError`, and the data must be the
 * same afterwards.
 */
const ds = makeMiniDataset(60);

const refused: Array<[string, string, Array<string | number | null>?]> = [
  // writes and DDL
  ['insert', "INSERT INTO zones (zone_id, name) VALUES ('Z9', 'x')"],
  ['insert select', 'INSERT INTO zones SELECT * FROM zones'],
  ['replace', "REPLACE INTO zones (zone_id, name) VALUES ('Z1', 'x')"],
  ['update', "UPDATE zones SET name = 'x'"],
  ['update bound', 'UPDATE zones SET name = ? WHERE zone_id = ?', ['x', 'Z1']],
  ['delete', 'DELETE FROM zones'],
  ['drop table', 'DROP TABLE zones'],
  ['create table', 'CREATE TABLE evil (a)'],
  ['create table as', 'CREATE TABLE evil AS SELECT * FROM zones'],
  ['create temp table', 'CREATE TEMP TABLE evil (a)'],
  ['create view', 'CREATE VIEW v AS SELECT * FROM zones'],
  ['create trigger', "CREATE TRIGGER t AFTER INSERT ON zones BEGIN DELETE FROM zones; END"],
  ['create index', 'CREATE INDEX i ON zones (name)'],
  ['alter table', 'ALTER TABLE zones ADD COLUMN extra'],
  ['alter rename', 'ALTER TABLE zones RENAME TO gone'],
  ['vacuum', 'VACUUM'],
  ['reindex', 'REINDEX'],
  ['analyze', 'ANALYZE'],
  ['begin', 'BEGIN'],
  ['savepoint', 'SAVEPOINT s'],
  ['commit', 'COMMIT'],
  // ATTACH and friends
  ['attach memory', "ATTACH DATABASE ':memory:' AS other"],
  ['attach file', "ATTACH 'x.db' AS other"],
  ['attach bound', 'ATTACH ? AS other', [':memory:']],
  ['detach', 'DETACH DATABASE main'],
  // PRAGMA
  ['pragma query_only off', 'PRAGMA query_only = 0'],
  ['pragma read', 'PRAGMA query_only'],
  ['pragma table_info', 'PRAGMA table_info(zones)'],
  ['pragma writable_schema', 'PRAGMA writable_schema = 1'],
  ['pragma function', "SELECT * FROM pragma_table_info('zones')"],
  // recursive and other CTEs, compound selects, subqueries
  ['recursive cte', 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 1000000) SELECT count(*) FROM c'],
  ['recursive cte lower case', 'with recursive c(x) as (select 1 union all select x+1 from c where x < 5) select x from c'],
  ['plain cte', 'WITH c AS (SELECT zone_id FROM zones) SELECT zone_id FROM c'],
  ['union', 'SELECT zone_id FROM zones UNION SELECT zone_id FROM zones'],
  ['subquery in from', 'SELECT zone_id FROM (SELECT zone_id FROM zones)'],
  ['scalar subquery over another table', 'SELECT (SELECT count(*) FROM orders) FROM zones'],
  // joins over two tables
  ['join', 'SELECT zones.zone_id FROM zones JOIN orders ON orders.zone_id = zones.zone_id'],
  ['comma join two tables', 'SELECT zones.zone_id FROM zones, orders'],
  // extensions
  ['load_extension', "SELECT load_extension('evil')"],
  ['load_extension 2', "SELECT load_extension('evil', 'entry')"],
  ['load_extension bound', 'SELECT load_extension(?)', ['evil']],
  // functions not on the list
  ['random', 'SELECT random() FROM zones'],
  ['randomblob', 'SELECT randomblob(1000000) FROM zones'],
  ['zeroblob', 'SELECT zeroblob(1000000000) FROM zones'],
  ['printf', "SELECT printf('%1000000d', 1) FROM zones"],
  ['hex', "SELECT hex('x') FROM zones"],
  ['replace function', "SELECT replace(name, 'a', 'b') FROM zones"],
  ['group_concat', 'SELECT group_concat(name) FROM zones'],
  ['json_extract', "SELECT json_extract('{}', '$') FROM zones"],
  ['sqlite_version', 'SELECT sqlite_version()'],
  ['sqlite_source_id', 'SELECT sqlite_source_id()'],
  ['typeof', 'SELECT typeof(name) FROM zones'],
  ['total_changes', 'SELECT total_changes()'],
  ['last_insert_rowid', 'SELECT last_insert_rowid()'],
  ['date now', "SELECT date('now')"],
  ['glob function', "SELECT glob('*', name) FROM zones"],
  ['function in where', "SELECT zone_id FROM zones WHERE hex(name) = 'x'"],
  ['function in order by', 'SELECT zone_id FROM zones ORDER BY random()'],
  // denied columns
  ['denied full_name', 'SELECT full_name FROM drivers'],
  ['denied contact_ref', 'SELECT contact_ref FROM drivers'],
  ['denied both quoted', 'SELECT "driver_id", "full_name", "contact_ref" FROM "drivers"'],
  ['denied mixed case', 'SELECT "Full_Name" FROM "drivers"'],
  ['denied in where', 'SELECT driver_id FROM drivers WHERE full_name = ?', ['Driver 07']],
  ['denied in like', 'SELECT driver_id FROM drivers WHERE contact_ref LIKE ?', ['REF-%']],
  ['denied in order by', 'SELECT driver_id FROM drivers ORDER BY contact_ref'],
  ['denied in group by', 'SELECT count(*) FROM drivers GROUP BY full_name'],
  ['denied in function', 'SELECT length(full_name) FROM drivers'],
  ['denied qualified', 'SELECT drivers.full_name FROM drivers'],
  // internal tables, schema and hidden columns
  ['logs table', 'SELECT * FROM logs'],
  ['logs count', 'SELECT count(*) FROM logs'],
  ['deploys table', 'SELECT * FROM deploys'],
  ['config_changes table', 'SELECT * FROM config_changes'],
  ['sqlite_master', 'SELECT * FROM sqlite_master'],
  ['sqlite_schema', 'SELECT sql FROM sqlite_schema'],
  ['sqlite_temp_master', 'SELECT * FROM sqlite_temp_master'],
  ['rowid', 'SELECT rowid FROM zones'],
  ['oid', 'SELECT oid, zone_id FROM zones'],
  ['unknown table', 'SELECT * FROM nothing'],
  ['other schema', 'SELECT * FROM main.sqlite_master'],
  ['temp schema', 'SELECT * FROM temp.zones'],
  // several statements
  ['two statements', 'SELECT zone_id FROM zones; DROP TABLE zones'],
  ['two selects', 'SELECT 1; SELECT 2'],
  ['write after select', 'SELECT 1; INSERT INTO zones (zone_id) VALUES (1);'],
  ['empty', ''],
  ['blank', '   '],
];

const guardOnly: Array<[string, string]> = [
  // The authorizer reports an IN (SELECT ...) as the same single SELECT, so only the guard sees it.
  ['subquery in where', 'SELECT zone_id FROM zones WHERE zone_id IN (SELECT zone_id FROM zones)'],
  ['subquery with a comma join', 'SELECT zone_id FROM zones WHERE zone_id IN (SELECT a.zone_id FROM zones a, zones b, zones c)'],
  ['scalar subquery on the same table', 'SELECT (SELECT count(*) FROM zones) FROM zones'],
  ['self join', 'SELECT a.zone_id FROM zones a JOIN zones b ON 1 = 1'],
  ['self join three way', 'SELECT a.zone_id FROM orders a JOIN orders b JOIN orders c'],
  ['cross join', 'SELECT a.zone_id FROM zones a CROSS JOIN zones b'],
  ['natural join', 'SELECT zone_id FROM zones NATURAL JOIN zones'],
  ['comma self join', 'SELECT a.order_id FROM orders a, orders b, orders c'],
  ['comma self join no alias', 'SELECT 1 FROM orders, orders'],
  ['quote mix hides a join', `SELECT 1 AS "a'" FROM zones a JOIN zones b WHERE 'x' = 'x'`],
  ['quote mix hides a comma join', `SELECT 1 AS "a'" FROM zones a, zones b WHERE 'x' = 'x'`],
  ['table function', 'SELECT * FROM json_each(?)'],
  ['from parenthesis', 'SELECT * FROM (zones)'],
  ['line comment', 'SELECT zone_id FROM zones -- hide'],
  ['block comment', 'SELECT zone_id /* x */ FROM zones'],
];

function fingerprint(db: { all: StoreDb['all'] }): string {
  return JSON.stringify(TABLE_NAMES.map((t) => db.all(`SELECT * FROM "${t}" ORDER BY "${TABLES[t].pk}"`, [])));
}

describe('AC3: read-only store', () => {
  const authorizerOnly = openDb(ds, { textGuard: false });
  const store = createStore(ds);

  describe.each([
    ['through the store (guard and authorizer)', (sql: string, p: Array<string | number | null>) => store.execRows(sql, p)],
    ['authorizer alone (text guard off)', (sql: string, p: Array<string | number | null>) => authorizerOnly.all(sql, p)],
  ])('%s', (_name, run) => {
    it.each(refused)('refuses %s', (_label, sql, params = []) => {
      let err: unknown;
      try {
        run(sql, params);
      } catch (e) {
        err = e;
      }
      expect(err, `${sql} should have been refused`).toBeInstanceOf(StoreQueryError);
    });

    it('leaves the data exactly as it was after every attack', () => {
      const before = fingerprint({ all: run });
      for (const [, sql, params = []] of refused) {
        try {
          run(sql, params);
        } catch {
          /* expected */
        }
      }
      expect(fingerprint({ all: run })).toBe(before);
      expect(run('SELECT count(*) AS n FROM "zones"', [])).toEqual([{ n: 3 }]);
    });
  });

  it.each(guardOnly)('the text guard refuses %s (the one thing the authorizer cannot see)', (_label, sql) => {
    expect(() => store.execRows(sql, sql.includes('?') ? ['[]'] : [])).toThrow(StoreQueryError);
  });

  it('stores whole numbers as INTEGER, so text functions see 1004 and not 1004.0', () => {
    expect(store.execRows('SELECT "order_id" FROM "orders" WHERE "order_id" LIKE ? AND length("order_id") = 4 AND "order_id" = ?', ['%04', 1004])).toEqual([{ order_id: 1004 }]);
    expect(store.execRows('SELECT "capacity_per_window" FROM "capacity_profiles" WHERE "capacity_per_window" LIKE ?', ['25.%'])).toEqual([{ capacity_per_window: 25.5 }]);
    expect(store.execRows('SELECT "capacity_per_window" FROM "capacity_profiles" WHERE "profile_id" = ?', ['P1'])).toEqual([{ capacity_per_window: 40 }]);
  });

  it('marks refusals as denied', () => {
    for (const sql of ['DROP TABLE zones', 'SELECT random()', "ATTACH ':memory:' AS x", 'SELECT 1; SELECT 2', 'SELECT * FROM sqlite_master', 'PRAGMA query_only']) {
      try {
        authorizerOnly.all(sql, []);
        expect.unreachable(sql);
      } catch (e) {
        expect((e as StoreQueryError).reason, sql).toBe('denied');
      }
    }
  });

  it('keeps denied columns out of the database altogether', () => {
    for (const t of TABLE_NAMES) expect(authorizerOnly.schema[t]).toEqual(allowedColumns(t));
    expect(authorizerOnly.schema.drivers).toEqual(['driver_id', 'depot_id', 'zone_id']);
    const all = Object.values(authorizerOnly.schema).flat();
    for (const t of TABLE_NAMES) for (const c of TABLES[t].denied) expect(all).not.toContain(c);
    // and a star select shows only allowed columns
    expect(Object.keys(store.execRows('SELECT * FROM "drivers"', [])[0]!)).toEqual(['driver_id', 'depot_id', 'zone_id']);
    expect(JSON.stringify(store.execRows('SELECT * FROM "drivers"', []))).not.toMatch(/Driver 0|REF-/);
  });

  it('the denied values are nowhere in any text the store returns', () => {
    const everything: string[] = [];
    for (const t of TABLE_NAMES) everything.push(JSON.stringify(store.execRows(`SELECT * FROM "${t}"`, [])));
    for (const d of ds.tables.drivers) everything.push(store.getEvidence(`ROW-drivers-${String(d.driver_id)}`)!.text);
    everything.push(JSON.stringify(store.info()));
    for (const l of store.searchLogs({ from: '2026-03-14T00:00:00Z', to: '2026-03-15T00:00:00Z', levelMin: 'DEBUG', limit: 500, order: 'asc' })) everything.push(l.text);
    const blob = everything.join('\n');
    for (const d of ds.tables.drivers) {
      expect(blob).not.toContain(String(d.full_name));
      expect(blob).not.toContain(String(d.contact_ref));
    }
  });

  it('still answers the queries the tools need', () => {
    const rows = store.execRows(
      'SELECT "zone_id", lower("name") AS n, length("name") AS len FROM "zones" WHERE instr(lower("name"), ?) > 0 AND "name" LIKE ? AND coalesce("capacity_profile_id", ?) = ? ORDER BY "zone_id" ASC LIMIT 5 OFFSET 0',
      ['row', '%Row', 'none', 'none'],
    );
    expect(rows).toEqual([{ zone_id: 'Z3', n: 'harbour row', len: 11 }]);
    expect(store.execRows('SELECT min("capacity") AS lo, max("capacity") AS hi, abs(-2) AS a, upper(\'ab\') AS u FROM "slots"', [])).toEqual([{ lo: 40, hi: 40, a: 2, u: 'AB' }]);
    expect(store.execRows('SELECT "status", count(*) AS n FROM "orders" GROUP BY "status" ORDER BY "status"', [])).toEqual([
      { status: 'cancelled', n: 6 },
      { status: 'placed', n: 24 },
    ]);
    // words that are only text are not keywords
    expect(store.execRows('SELECT "zone_id" FROM "zones" WHERE "name" = ?', ["join union with; --"])).toEqual([]);
    expect(store.execRows("SELECT 'a; b' AS s FROM \"zones\" LIMIT 1", [])).toEqual([{ s: 'a; b' }]);
    expect(store.execRows('SELECT "zone_id" FROM "zones" ORDER BY "zone_id";', []).map((r) => r.zone_id)).toEqual(['Z1', 'Z2', 'Z3']);
  });

  it('every allowed function is a deliberate choice', () => {
    expect([...ALLOWED_FUNCTIONS].sort()).toEqual(
      ['abs', 'avg', 'coalesce', 'count', 'ifnull', 'instr', 'length', 'like', 'lower', 'ltrim', 'max', 'min', 'nullif', 'round', 'rtrim', 'substr', 'sum', 'trim', 'upper'].sort(),
    );
    for (const f of ['load_extension', 'random', 'randomblob', 'zeroblob', 'printf', 'sqlite_version']) expect(ALLOWED_FUNCTIONS.has(f)).toBe(false);
  });

  it('keeps the store working after refusals, even when user and internal statements interleave', () => {
    const q = { from: '2026-03-14T06:00:00Z', to: '2026-03-14T07:00:00Z', levelMin: 'INFO' as const, limit: 15, order: 'asc' as const };
    const first = store.searchLogs({ ...q, contains: 'zone=z2' });
    expect(first.length).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      expect(() => store.execRows('DROP TABLE zones', [])).toThrow();
      expect(store.execRows('SELECT count(*) AS n FROM "orders" WHERE "status" = ?', [i % 2 ? 'placed' : 'cancelled'])).toHaveLength(1);
      expect(store.searchLogs({ ...q, contains: 'zone=z2' })).toEqual(first);
      expect(store.searchLogs({ ...q, contains: `req=${1000 + i + 11}` })).toHaveLength(1);
      expect(store.getLogContext('LOG-000010', 1, 1, false)).toHaveLength(3);
    }
  });
});
