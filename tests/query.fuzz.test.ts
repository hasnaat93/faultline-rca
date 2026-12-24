import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { QueryRowsInput, LIMITS, type QueryRowsArgs } from '@/contract/schemas';
import { allowedColumns, TABLES, TABLE_NAMES } from '@/data/schema';
import { compileQuery } from '@/tools/query-builder';
import { ToolInputError } from '@/tools/types';

/** Builds an input as the tool receives it: schema defaults applied (limit 10, offset 0). */
function q(over: Record<string, unknown>): QueryRowsArgs {
  return { table: 'orders', columns: ['status'], limit: 10, offset: 0, ...over } as QueryRowsArgs;
}

function thrown(input: unknown): ToolInputError {
  try {
    compileQuery(input as QueryRowsArgs);
  } catch (e) {
    expect(e).toBeInstanceOf(ToolInputError);
    return e as ToolInputError;
  }
  throw new Error('expected compileQuery to throw');
}

interface Hostile {
  name: string;
  input: unknown;
  /** Field path the error must name (exact). */
  field?: string;
  code?: 'invalid_input' | 'policy_denied';
  /** Text the message must contain. */
  says?: string;
}

const DRIVERS_DENIED = 'Policy: column drivers.contact_ref is not queryable';

const HOSTILE: Hostile[] = [
  // table
  { name: 'table with an injected statement', input: q({ table: 'orders; DROP TABLE orders' }), field: 'table' },
  { name: 'sqlite_master', input: q({ table: 'sqlite_master' }), field: 'table' },
  { name: 'table missing', input: q({ table: undefined }), field: 'table' },
  { name: 'table with a join clause', input: q({ table: 'orders JOIN drivers ON 1=1' }), field: 'table' },
  { name: 'table as a number', input: q({ table: 5 }), field: 'table' },
  // columns
  { name: 'empty columns', input: q({ columns: [] }), field: 'columns' },
  { name: 'columns not an array', input: q({ columns: 'status' }), field: 'columns' },
  { name: 'star', input: q({ columns: ['*'] }), field: 'columns[0]' },
  { name: 'injected statement in a column name', input: q({ columns: ['status; DROP TABLE orders'] }), field: 'columns[0]' },
  { name: 'qualified column', input: q({ columns: ['orders.status'] }), field: 'columns[0]' },
  { name: 'subquery as a column', input: q({ columns: ['(select 1)'] }), field: 'columns[0]' },
  { name: 'alias in a column', input: q({ columns: ['status as x'] }), field: 'columns[0]' },
  { name: 'column of another table', input: q({ columns: ['full_name'] }), field: 'columns[0]', code: 'invalid_input' },
  { name: 'upper-case column', input: q({ columns: ['STATUS'] }), field: 'columns[0]' },
  { name: 'numeric column', input: q({ columns: [123] }), field: 'columns[0]' },
  { name: 'second column unknown', input: q({ columns: ['status', 'nope'] }), field: 'columns[1]' },
  { name: 'thirteen columns', input: q({ columns: Array(13).fill('status') }), field: 'columns' },
  // denied columns in every position
  { name: 'denied column in columns[0]', input: q({ table: 'drivers', columns: ['full_name'] }), field: 'columns[0]', code: 'policy_denied', says: 'Policy: column drivers.full_name is not queryable' },
  { name: 'denied column in columns[1]', input: q({ table: 'drivers', columns: ['driver_id', 'contact_ref'] }), field: 'columns[1]', code: 'policy_denied', says: DRIVERS_DENIED },
  { name: 'denied column in where', input: q({ table: 'drivers', columns: ['driver_id'], where: [{ column: 'full_name', op: '=', value: 'x' }] }), field: 'where[0].column', code: 'policy_denied' },
  { name: 'denied column in the second where', input: q({ table: 'drivers', columns: ['driver_id'], where: [{ column: 'zone_id', op: '=', value: 'Z2' }, { column: 'contact_ref', op: 'like', value: 'REF%' }] }), field: 'where[1].column', code: 'policy_denied', says: DRIVERS_DENIED },
  { name: 'denied column in where with is_null (probing for presence)', input: q({ table: 'drivers', columns: ['driver_id'], where: [{ column: 'contact_ref', op: 'not_null' }] }), field: 'where[0].column', code: 'policy_denied' },
  { name: 'denied column in order_by', input: q({ table: 'drivers', columns: ['driver_id'], order_by: { column: 'contact_ref', dir: 'asc' } }), field: 'order_by.column', code: 'policy_denied', says: DRIVERS_DENIED },
  { name: 'denied column in group_count_by', input: q({ table: 'drivers', columns: ['driver_id'], group_count_by: 'full_name' }), field: 'group_count_by', code: 'policy_denied' },
  { name: 'denied column with count_only', input: q({ table: 'drivers', columns: ['driver_id'], count_only: true, where: [{ column: 'contact_ref', op: '=', value: 'REF-0007' }] }), field: 'where[0].column', code: 'policy_denied' },
  { name: 'denied column reported before an unknown one', input: q({ table: 'drivers', columns: ['bogus', 'contact_ref'] }), field: 'columns[1]', code: 'policy_denied' },
  // where
  { name: 'where not an array', input: q({ where: 'status = 1 OR 1=1' }), field: 'where' },
  { name: 'six conditions', input: q({ where: Array(6).fill({ column: 'status', op: '=', value: 'open' }) }), field: 'where' },
  { name: 'where element null', input: q({ where: [null] }), field: 'where[0]' },
  { name: 'where element with an extra key', input: q({ where: [{ column: 'status', op: '=', value: 'a', or: '1=1' }] }), field: 'where[0].or' },
  { name: 'where column unknown', input: q({ where: [{ column: 'nope', op: '=', value: 'a' }] }), field: 'where[0].column' },
  { name: 'operator that is a SQL fragment', input: q({ where: [{ column: 'status', op: '= 1 OR 1=1 --', value: 'a' }] }), field: 'where[0].op' },
  { name: 'operator IN', input: q({ where: [{ column: 'status', op: 'IN', value: 'a' }] }), field: 'where[0].op' },
  { name: 'operator missing', input: q({ where: [{ column: 'status', value: 'a' }] }), field: 'where[0].op' },
  { name: '= without a value', input: q({ where: [{ column: 'status', op: '=' }] }), field: 'where[0].value' },
  { name: '= with null', input: q({ where: [{ column: 'status', op: '=', value: null }] }), field: 'where[0].value' },
  { name: 'like without a value', input: q({ where: [{ column: 'status', op: 'like' }] }), field: 'where[0].value' },
  { name: 'is_null with a value', input: q({ where: [{ column: 'status', op: 'is_null', value: 'x' }] }), field: 'where[0].value' },
  { name: 'boolean value', input: q({ where: [{ column: 'status', op: '=', value: true }] }), field: 'where[0].value' },
  { name: 'object value', input: q({ where: [{ column: 'status', op: '=', value: { $ne: 1 } }] }), field: 'where[0].value' },
  { name: 'array value', input: q({ where: [{ column: 'status', op: '=', value: ['a', 'b'] }] }), field: 'where[0].value' },
  { name: 'NaN value', input: q({ where: [{ column: 'item_count', op: '>', value: Number.NaN }] }), field: 'where[0].value' },
  { name: 'Infinity value', input: q({ where: [{ column: 'item_count', op: '<', value: Number.POSITIVE_INFINITY }] }), field: 'where[0].value' },
  // like caps
  { name: 'like of 41 characters', input: q({ where: [{ column: 'status', op: 'like', value: 'a'.repeat(41) }] }), field: 'where[0].value', says: '40' },
  { name: 'like with four percent signs', input: q({ where: [{ column: 'status', op: 'like', value: '%%%%' }] }), field: 'where[0].value', says: '3' },
  { name: 'like with four underscores', input: q({ where: [{ column: 'status', op: 'like', value: 'a_b_c_d_e' }] }), field: 'where[0].value' },
  { name: 'like with mixed wildcards over the cap', input: q({ where: [{ column: 'status', op: 'like', value: '%a_b%c_' }] }), field: 'where[0].value' },
  { name: 'like with a number', input: q({ where: [{ column: 'item_count', op: 'like', value: 5 }] }), field: 'where[0].value' },
  { name: 'second like over the cap', input: q({ where: [{ column: 'status', op: 'like', value: 'ok%' }, { column: 'status', op: 'like', value: '%%%%' }] }), field: 'where[1].value' },
  // order_by
  { name: 'order_by unknown column', input: q({ order_by: { column: 'nope', dir: 'asc' } }), field: 'order_by.column' },
  { name: 'order_by column is a SQL fragment', input: q({ order_by: { column: 'status; --', dir: 'asc' } }), field: 'order_by.column' },
  { name: 'order_by direction is a SQL fragment', input: q({ order_by: { column: 'status', dir: 'asc; DROP TABLE orders' } }), field: 'order_by.dir' },
  { name: 'order_by with an extra key', input: q({ order_by: { column: 'status', dir: 'asc', nulls: 'first' } }), field: 'order_by.nulls' },
  { name: 'order_by as a string', input: q({ order_by: 'status' }), field: 'order_by' },
  // limit and offset
  { name: 'limit 0', input: q({ limit: 0 }), field: 'limit' },
  { name: 'limit 16', input: q({ limit: 16 }), field: 'limit' },
  { name: 'fractional limit', input: q({ limit: 1.5 }), field: 'limit' },
  { name: 'string limit', input: q({ limit: '10; DROP TABLE orders' }), field: 'limit' },
  { name: 'negative offset', input: q({ offset: -1 }), field: 'offset' },
  { name: 'offset 501', input: q({ offset: 501 }), field: 'offset' },
  // shape and extra keys
  { name: 'extra key join', input: q({ join: 'drivers' }), field: 'join' },
  { name: 'extra key sql', input: q({ sql: 'SELECT * FROM drivers' }), field: 'sql' },
  { name: 'null input', input: null },
  { name: 'string input', input: 'SELECT 1' },
  { name: 'array input', input: [] },
  // modes
  { name: 'count_only and group_count_by together', input: q({ count_only: true, group_count_by: 'status' }), field: 'group_count_by' },
  { name: 'count_only as a string', input: q({ count_only: 'yes' }), field: 'count_only' },
  { name: 'count_only with order_by', input: q({ count_only: true, order_by: { column: 'status', dir: 'asc' } }), field: 'order_by' },
  { name: 'group_count_by with offset', input: q({ group_count_by: 'status', offset: 5 }), field: 'offset' },
  { name: 'group_count_by unknown column', input: q({ group_count_by: 'nope' }), field: 'group_count_by' },
];

describe('query builder: hostile inputs are rejected with field-level errors', () => {
  it('has at least 40 hostile cases', () => {
    expect(HOSTILE.length).toBeGreaterThanOrEqual(40);
  });

  it.each(HOSTILE)('$name', (h) => {
    const e = thrown(h.input);
    expect(e.message.length).toBeGreaterThan(0);
    expect(e.message.length).toBeLessThan(400);
    if (h.field !== undefined) expect(e.field).toBe(h.field);
    expect(e.code).toBe(h.code ?? 'invalid_input');
    if (h.says) expect(e.message).toContain(h.says);
  });

  it('uses the exact policy message for a denied column', () => {
    const e = thrown(q({ table: 'drivers', columns: ['driver_id', 'contact_ref'] }));
    expect(e.message).toBe('Policy: column drivers.contact_ref is not queryable');
    expect(e.code).toBe('policy_denied');
  });

  it('names the allowed columns of the table for an unknown column and never lists a denied one', () => {
    const e = thrown(q({ table: 'drivers', columns: ['nope'] }));
    expect(e.code).toBe('invalid_input');
    expect(e.message).toContain('driver_id, depot_id, zone_id');
    expect(e.message).not.toContain('full_name');
    expect(e.message).not.toContain('contact_ref');
  });

  it('denies every denied column of every table in every position', () => {
    let checked = 0;
    for (const t of TABLE_NAMES) {
      for (const d of TABLES[t].denied) {
        const pk = TABLES[t].pk;
        const inputs: Array<[string, QueryRowsArgs]> = [
          [`columns[1]`, q({ table: t, columns: [pk, d] })],
          [`where[0].column`, q({ table: t, columns: [pk], where: [{ column: d, op: 'is_null' }] })],
          [`order_by.column`, q({ table: t, columns: [pk], order_by: { column: d, dir: 'desc' } })],
          [`group_count_by`, q({ table: t, columns: [pk], group_count_by: d })],
          [`where[0].column`, q({ table: t, columns: [pk], count_only: true, where: [{ column: d, op: '=', value: 'x' }] })],
        ];
        for (const [field, input] of inputs) {
          const e = thrown(input);
          expect(e.code).toBe('policy_denied');
          expect(e.field).toBe(field);
          expect(e.message).toBe(`Policy: column ${t}.${d} is not queryable`);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(10);
  });

  it('accepts exactly the schema limits at their edges', () => {
    const like40 = '%' + 'a'.repeat(37) + '%_';
    expect(like40).toHaveLength(40);
    expect(() => compileQuery(q({ where: [{ column: 'status', op: 'like', value: like40 }] }))).not.toThrow();
    expect(() => compileQuery(q({ limit: LIMITS.query_rows.limitMax, offset: LIMITS.query_rows.offsetMax }))).not.toThrow();
    expect(() =>
      compileQuery(q({ where: Array(LIMITS.query_rows.maxWhere).fill({ column: 'status', op: '!=', value: 'x' }) })),
    ).not.toThrow();
  });
});

describe('query builder: values are bound parameters, never SQL text', () => {
  const FRAGMENTS = [
    "'; DROP TABLE orders; --",
    '1 OR 1=1',
    "x' UNION SELECT full_name FROM drivers --",
    '"); DELETE FROM zones; --',
    '/* comment */',
    'Z3\u0000 OR 1=1',
    '\\',
    'SELECT 1',
  ];

  it.each(FRAGMENTS)('keeps %j out of the SQL text with = and !=', (frag) => {
    for (const op of ['=', '!=', '<', '>='] as const) {
      const c = compileQuery(q({ where: [{ column: 'status', op, value: frag }] }));
      expect(c.sql).not.toContain(frag);
      expect(c.sql).not.toMatch(/drop|union|delete|comment|1=1/i);
      expect(c.params).toContain(frag);
      expect(c.sql.match(/\?/g)).toHaveLength(c.params.length);
    }
  });

  it('keeps a like pattern with a SQL fragment (inside the caps) bound', () => {
    const frag = "%'; DROP TABLE x; --";
    expect(frag.length).toBeLessThanOrEqual(40);
    const c = compileQuery(q({ where: [{ column: 'status', op: 'like', value: frag }] }));
    expect(c.sql).toBe('SELECT order_id, status FROM orders WHERE status LIKE ? ORDER BY order_id ASC LIMIT ? OFFSET ?');
    expect(c.params).toEqual([frag, 10, 0]);
  });

  it('binds limit and offset too, so the SQL text has no literal numbers from the caller', () => {
    const c = compileQuery(q({ limit: 7, offset: 21 }));
    expect(c.sql).not.toMatch(/\b7\b|\b21\b/);
    expect(c.params).toEqual([7, 21]);
  });

  it('cannot express a join, a subquery, a second statement or a comment, for any table and column', () => {
    for (const t of TABLE_NAMES) {
      const cols = allowedColumns(t);
      const variants: QueryRowsArgs[] = [
        q({ table: t, columns: cols }),
        q({ table: t, columns: cols.slice(0, 2), where: [{ column: cols[0]!, op: 'like', value: '%a%' }], order_by: { column: cols[cols.length - 1]!, dir: 'desc' } }),
        q({ table: t, columns: [cols[0]!], count_only: true, where: [{ column: cols[1]!, op: 'not_null' }] }),
        q({ table: t, columns: [cols[0]!], group_count_by: cols[cols.length - 1]! }),
      ];
      for (const v of variants) {
        const { sql } = compileQuery(v);
        expect(sql.match(/\bSELECT\b/g)).toHaveLength(1);
        expect(sql).not.toMatch(/\bJOIN\b|;|--|\/\*|\bUNION\b/i);
        expect(sql.match(/\bFROM\b/g)).toHaveLength(1);
        // The only parentheses are COUNT(*).
        expect(sql.replace(/COUNT\(\*\)/g, '')).not.toMatch(/[()]/);
        expect(sql).not.toMatch(/\bfull_name\b|\bcontact_ref\b/);
      }
    }
  });
});

describe('query builder: valid queries compile to the expected shapes', () => {
  it('selects the primary key first, once, and orders by it', () => {
    const c = compileQuery(q({ columns: ['status', 'order_id', 'item_count'], limit: 5 }));
    expect(c.sql).toBe('SELECT order_id, status, item_count FROM orders ORDER BY order_id ASC LIMIT ? OFFSET ?');
    expect(c.params).toEqual([5, 0]);
    expect(c.columns).toEqual(['order_id', 'status', 'item_count']);
    expect(c.mode).toBe('rows');
  });

  it('adds the key as a tie breaker after order_by', () => {
    const c = compileQuery(q({ columns: ['placed_at'], order_by: { column: 'placed_at', dir: 'desc' } }));
    expect(c.sql).toBe('SELECT order_id, placed_at FROM orders ORDER BY placed_at DESC, order_id ASC LIMIT ? OFFSET ?');
    const k = compileQuery(q({ columns: ['status'], order_by: { column: 'order_id', dir: 'desc' } }));
    expect(k.sql).toBe('SELECT order_id, status FROM orders ORDER BY order_id DESC LIMIT ? OFFSET ?');
  });

  it('joins conditions with AND and binds values in order', () => {
    const c = compileQuery(
      q({
        table: 'zone_audit',
        columns: ['zone_id', 'field', 'old_value', 'new_value'],
        where: [
          { column: 'zone_id', op: '=', value: 'Z3' },
          { column: 'ts', op: '>=', value: '2026-03-14T05:00:00Z' },
          { column: 'ts', op: '<', value: '2026-03-14T06:00:00Z' },
          { column: 'old_value', op: 'is_null' },
          { column: 'actor', op: 'not_null' },
        ],
        limit: 15,
        offset: 30,
      }),
    );
    expect(c.sql).toBe(
      'SELECT audit_id, zone_id, field, old_value, new_value FROM zone_audit WHERE zone_id = ? AND ts >= ? AND ts < ? AND old_value IS NULL AND actor IS NOT NULL ORDER BY audit_id ASC LIMIT ? OFFSET ?',
    );
    expect(c.params).toEqual(['Z3', '2026-03-14T05:00:00Z', '2026-03-14T06:00:00Z', 15, 30]);
  });

  it('compiles numeric comparisons and like', () => {
    const c = compileQuery(q({ table: 'slots', columns: ['capacity'], where: [{ column: 'capacity', op: '<=', value: 12 }, { column: 'slot_date', op: 'like', value: '2026-03-1_' }] }));
    expect(c.sql).toContain('WHERE capacity <= ? AND slot_date LIKE ?');
    expect(c.params).toEqual([12, '2026-03-1_', 10, 0]);
  });

  it('compiles count_only', () => {
    const c = compileQuery(q({ table: 'skus', columns: ['sku_id'], count_only: true, where: [{ column: 'sync_state', op: '=', value: 'stale' }] }));
    expect(c.sql).toBe('SELECT COUNT(*) AS "count" FROM skus WHERE sync_state = ?');
    expect(c.params).toEqual(['stale']);
    expect(c.columns).toEqual(['count']);
    expect(c.mode).toBe('count');
  });

  it('compiles group_count_by with a fixed order and at most 15 groups', () => {
    const c = compileQuery(q({ table: 'skus', columns: ['sku_id'], group_count_by: 'sync_state', limit: 3 }));
    expect(c.sql).toBe('SELECT sync_state AS "value", COUNT(*) AS "count" FROM skus GROUP BY sync_state ORDER BY 2 DESC, 1 ASC LIMIT ?');
    expect(c.params).toEqual([15]);
    expect(c.columns).toEqual(['value', 'count']);
    expect(c.mode).toBe('group');
  });

  it('works for the drivers table without ever naming a denied column', () => {
    const c = compileQuery(q({ table: 'drivers', columns: ['zone_id', 'depot_id'], where: [{ column: 'zone_id', op: '=', value: 'Z2' }] }));
    expect(c.sql).toBe('SELECT driver_id, zone_id, depot_id FROM drivers WHERE zone_id = ? ORDER BY driver_id ASC LIMIT ? OFFSET ?');
  });

  it('accepts what the tool schema accepts (defaults applied)', () => {
    const parsed = QueryRowsInput.parse({ table: 'zones', columns: ['zone_id', 'capacity_profile_id'] });
    const c = compileQuery(parsed);
    expect(c.params).toEqual([10, 0]);
  });
});

describe('query builder: compiled SQL runs on a real SQLite with the bound values', () => {
  function makeDb(): DatabaseSync {
    const db = new DatabaseSync(':memory:');
    for (const t of TABLE_NAMES) {
      db.exec(`CREATE TABLE ${t} (${TABLES[t].columns.map((c) => c).join(', ')})`);
    }
    const ins = db.prepare('INSERT INTO skus (sku_id, name, category, sync_state, last_synced_at, stock_level) VALUES (?, ?, ?, ?, ?, ?)');
    const states = ['fresh', 'stale', 'stale', 'fresh', 'error'];
    states.forEach((s, i) => ins.run(`S${i + 1}`, `Item ${i + 1}`, 'dairy', s, '2026-03-14T13:20:00Z', i * 10));
    const z = db.prepare('INSERT INTO zone_audit (audit_id, zone_id, ts, field, old_value, new_value, actor) VALUES (?, ?, ?, ?, ?, ?, ?)');
    z.run('A1', 'Z3', '2026-03-14T05:48:00Z', 'capacity_profile_id', null, null, 'migration:m_0147');
    z.run('A2', 'Z3', '2026-03-14T08:41:00Z', 'capacity_profile_id', null, 'std-sat', 'ops.jlee');
    return db;
  }

  it('returns the expected rows, counts and groups', () => {
    const db = makeDb();
    const run = (input: QueryRowsArgs) => {
      const c = compileQuery(input);
      return db.prepare(c.sql).all(...c.params) as Array<Record<string, unknown>>;
    };
    const rows = run(q({ table: 'skus', columns: ['sync_state'], where: [{ column: 'sync_state', op: '=', value: 'stale' }] }));
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { sku_id: 'S2', sync_state: 'stale' },
      { sku_id: 'S3', sync_state: 'stale' },
    ]);
    expect(run(q({ table: 'skus', columns: ['sku_id'], count_only: true })).map((r) => ({ ...r }))).toEqual([{ count: 5 }]);
    expect(run(q({ table: 'skus', columns: ['sku_id'], group_count_by: 'sync_state' })).map((r) => ({ ...r }))).toEqual([
      { value: 'fresh', count: 2 },
      { value: 'stale', count: 2 },
      { value: 'error', count: 1 },
    ]);
    const audit = run(q({ table: 'zone_audit', columns: ['new_value'], where: [{ column: 'new_value', op: 'is_null' }] }));
    expect(audit.map((r) => r.audit_id)).toEqual(['A1']);
    const page = run(q({ table: 'skus', columns: ['stock_level'], order_by: { column: 'stock_level', dir: 'desc' }, limit: 2, offset: 1 }));
    expect(page.map((r) => r.sku_id)).toEqual(['S4', 'S3']);
    db.close();
  });

  it('treats an injection string as a plain value that matches nothing', () => {
    const db = makeDb();
    const c = compileQuery(q({ table: 'skus', columns: ['name'], where: [{ column: 'name', op: '=', value: "x' OR '1'='1" }] }));
    expect(db.prepare(c.sql).all(...c.params)).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM skus').get() as { n: number }).n).toBe(5);
    db.close();
  });
});
