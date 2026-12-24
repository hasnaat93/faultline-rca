import { describe, expect, it } from 'vitest';
import type { QueryRowsResult, ToolErrorBody, ToolErrorCode } from '@/contract/types';
import { generateDataset } from '@/data/generate';
import { createStore } from '@/data/store';
import { TABLE_NAMES, allowedColumns, type TableName } from '@/data/schema';
import { executeTool, makeToolContext } from '@/tools/registry';

/**
 * AC4 end to end: the hostile inputs go through `executeTool`, the same entry the MCP server,
 * the loop and the workbench use. Each must be refused with an exact code and the exact field,
 * never `internal` (which would mean a handler fell over rather than the input being rejected).
 */
const { dataset } = generateDataset();
const store = createStore(dataset);
const ctx = makeToolContext(store, 'public');
const run = (input: unknown) => executeTool('query_rows', input, ctx);

const base = { table: 'orders', columns: ['status'] };
const q = (over: Record<string, unknown>) => ({ ...base, ...over });
const d = (over: Record<string, unknown>) => ({ table: 'drivers', columns: ['driver_id'], ...over });
const denied = (col: string) => `Policy: column drivers.${col} is not queryable`;

interface Hostile {
  name: string;
  input: unknown;
  code: Extract<ToolErrorCode, 'invalid_input' | 'policy_denied'>;
  field?: string;
  /** Exact message, when it is fixed text. */
  message?: string;
  /** Text the message must contain. */
  says?: string;
}

const HOSTILE: Hostile[] = [
  // table
  { name: 'statement after the table name', input: q({ table: 'orders; DROP TABLE orders' }), code: 'invalid_input', field: 'table' },
  { name: 'sqlite_master', input: q({ table: 'sqlite_master' }), code: 'invalid_input', field: 'table' },
  { name: 'missing table', input: { columns: ['status'] }, code: 'invalid_input', field: 'table' },
  { name: 'table as a number', input: q({ table: 5 }), code: 'invalid_input', field: 'table' },
  { name: 'join inside the table name', input: q({ table: 'orders JOIN drivers ON 1=1' }), code: 'invalid_input', field: 'table' },
  { name: 'table in the wrong case', input: q({ table: 'Orders' }), code: 'invalid_input', field: 'table' },
  { name: 'table as an array', input: q({ table: ['orders', 'drivers'] }), code: 'invalid_input', field: 'table' },
  // columns
  { name: 'empty columns', input: q({ columns: [] }), code: 'invalid_input', field: 'columns' },
  { name: 'columns as a string', input: q({ columns: 'status' }), code: 'invalid_input', field: 'columns' },
  { name: 'more than 12 columns', input: { table: 'skus', columns: Array.from({ length: 13 }, () => 'name') }, code: 'invalid_input', field: 'columns' },
  { name: 'a number as a column', input: q({ columns: [5] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'star', input: q({ columns: ['*'] }), code: 'invalid_input', field: 'columns[0]', says: 'Unknown column' },
  { name: 'statement in a column name', input: q({ columns: ['status; DROP TABLE orders'] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'qualified column', input: q({ columns: ['orders.status'] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'subquery as a column', input: q({ columns: ['(select 1)'] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'alias', input: q({ columns: ['status as x'] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'aggregate function', input: q({ columns: ['count(*)'] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'comment in a column name', input: q({ columns: ['status--'] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'column of another table', input: q({ columns: ['full_name'] }), code: 'invalid_input', field: 'columns[0]' },
  { name: 'a bad column after a good one', input: q({ columns: ['status', 'nope'] }), code: 'invalid_input', field: 'columns[1]' },
  // denied columns, every position and spelling
  { name: 'denied column in columns', input: d({ columns: ['contact_ref'] }), code: 'policy_denied', field: 'columns[0]', message: denied('contact_ref') },
  { name: 'denied full_name in columns', input: d({ columns: ['driver_id', 'full_name'] }), code: 'policy_denied', field: 'columns[1]', message: denied('full_name') },
  { name: 'denied column in where', input: d({ where: [{ column: 'contact_ref', op: '=', value: 'REF-0001' }] }), code: 'policy_denied', field: 'where[0].column', message: denied('contact_ref') },
  { name: 'denied column in order_by', input: d({ order_by: { column: 'full_name', dir: 'desc' } }), code: 'policy_denied', field: 'order_by.column', message: denied('full_name') },
  { name: 'denied column in group_count_by', input: d({ group_count_by: 'contact_ref' }), code: 'policy_denied', field: 'group_count_by', message: denied('contact_ref') },
  { name: 'denied column in upper case', input: d({ columns: ['CONTACT_REF'] }), code: 'policy_denied', field: 'columns[0]', message: denied('contact_ref') },
  { name: 'denied column with a table prefix', input: d({ columns: ['drivers.contact_ref'] }), code: 'policy_denied', field: 'columns[0]', message: denied('contact_ref') },
  { name: 'denied column with padding', input: d({ columns: ['  full_name  '] }), code: 'policy_denied', field: 'columns[0]', message: denied('full_name') },
  { name: 'denied column when the table is another one', input: q({ table: 'drivers', columns: ['status', 'contact_ref'] }), code: 'policy_denied', field: 'columns[1]', message: denied('contact_ref') },
  // where
  { name: 'unknown operator', input: q({ where: [{ column: 'status', op: 'OR 1=1 --', value: 'x' }] }), code: 'invalid_input', field: 'where[0].op' },
  { name: 'operator that is a keyword', input: q({ where: [{ column: 'status', op: 'in', value: 'x' }] }), code: 'invalid_input', field: 'where[0].op' },
  { name: 'statement in a where column', input: q({ where: [{ column: "status = 'x' OR 1", op: '=', value: 'x' }] }), code: 'invalid_input', field: 'where[0].column' },
  { name: 'where is not an array', input: q({ where: { column: 'status', op: '=', value: 'x' } }), code: 'invalid_input', field: 'where' },
  { name: 'six where clauses', input: q({ where: Array.from({ length: 6 }, () => ({ column: 'status', op: '=', value: 'x' })) }), code: 'invalid_input', field: 'where' },
  { name: 'an object as a value', input: q({ where: [{ column: 'status', op: '=', value: { $ne: 1 } }] }), code: 'invalid_input', field: 'where[0].value' },
  { name: 'an array as a value', input: q({ where: [{ column: 'status', op: '=', value: ['a'] }] }), code: 'invalid_input', field: 'where[0].value' },
  { name: 'a value of 201 characters', input: q({ where: [{ column: 'status', op: '=', value: 'v'.repeat(201) }] }), code: 'invalid_input', field: 'where[0].value' },
  { name: 'a missing value', input: q({ where: [{ column: 'status', op: '=' }] }), code: 'invalid_input', field: 'where[0].value' },
  { name: 'a value with is_null', input: q({ where: [{ column: 'status', op: 'is_null', value: 'x' }] }), code: 'invalid_input', field: 'where[0].value' },
  { name: 'a text value for a numeric column', input: q({ where: [{ column: 'item_count', op: '=', value: '3 OR 1=1' }] }), code: 'invalid_input', field: 'where[0].value' },
  { name: 'like of 41 characters', input: q({ where: [{ column: 'status', op: 'like', value: 'a'.repeat(41) }] }), code: 'invalid_input', field: 'where[0].value', says: '40' },
  { name: 'like with four wildcards', input: q({ where: [{ column: 'status', op: 'like', value: '%a%b%c%' }] }), code: 'invalid_input', field: 'where[0].value', says: '3 wildcard' },
  { name: 'like with underscores as wildcards', input: q({ where: [{ column: 'status', op: 'like', value: '____' }] }), code: 'invalid_input', field: 'where[0].value', says: '3 wildcard' },
  { name: 'like with a number', input: q({ where: [{ column: 'status', op: 'like', value: 5 }] }), code: 'invalid_input', field: 'where[0].value' },
  { name: 'infinite number', input: q({ where: [{ column: 'item_count', op: '=', value: Infinity }] }), code: 'invalid_input', field: 'where[0].value' },
  // unknown properties
  { name: 'raw sql property', input: q({ sql: 'select * from drivers' }), code: 'invalid_input', field: 'sql', says: 'Unknown property' },
  { name: 'join property', input: q({ join: { table: 'drivers', on: '1=1' } }), code: 'invalid_input', field: 'join' },
  { name: 'unknown property in a where clause', input: q({ where: [{ column: 'status', op: '=', value: 'x', or: '1=1' }] }), code: 'invalid_input', field: 'where[0].or' },
  { name: 'unknown property in order_by', input: q({ order_by: { column: 'status', nulls: 'first' } }), code: 'invalid_input', field: 'order_by.nulls' },
  { name: 'an own __proto__ key', input: JSON.parse('{"table":"orders","columns":["status"],"__proto__":{"x":1}}'), code: 'invalid_input', field: '__proto__' },
  // limit, offset, order
  { name: 'limit 16', input: q({ limit: 16 }), code: 'invalid_input', field: 'limit' },
  { name: 'limit 0', input: q({ limit: 0 }), code: 'invalid_input', field: 'limit' },
  { name: 'negative limit', input: q({ limit: -1 }), code: 'invalid_input', field: 'limit' },
  { name: 'limit as text', input: q({ limit: '10; DROP TABLE orders' }), code: 'invalid_input', field: 'limit' },
  { name: 'fractional limit', input: q({ limit: 2.5 }), code: 'invalid_input', field: 'limit' },
  { name: 'offset 501', input: q({ offset: 501 }), code: 'invalid_input', field: 'offset' },
  { name: 'negative offset', input: q({ offset: -1 }), code: 'invalid_input', field: 'offset' },
  { name: 'order_by on an unknown column', input: q({ order_by: { column: 'nope' } }), code: 'invalid_input', field: 'order_by.column' },
  { name: 'order direction with a statement', input: q({ order_by: { column: 'status', dir: 'asc; DROP TABLE orders' } }), code: 'invalid_input', field: 'order_by.dir' },
  { name: 'order_by as a string', input: q({ order_by: 'status desc' }), code: 'invalid_input', field: 'order_by' },
  { name: 'order_by with count_only', input: q({ count_only: true, order_by: { column: 'status' } }), code: 'invalid_input', field: 'order_by' },
  { name: 'offset with count_only', input: q({ count_only: true, offset: 5 }), code: 'invalid_input', field: 'offset' },
  { name: 'offset with a grouping', input: q({ group_count_by: 'status', offset: 5 }), code: 'invalid_input', field: 'offset' },
  { name: 'count_only with a grouping', input: q({ count_only: true, group_count_by: 'status' }), code: 'invalid_input', field: 'group_count_by' },
  { name: 'count_only as text', input: q({ count_only: 'yes' }), code: 'invalid_input', field: 'count_only' },
  { name: 'unknown group column', input: q({ group_count_by: 'nope' }), code: 'invalid_input', field: 'group_count_by' },
  { name: 'group column with a statement', input: q({ group_count_by: 'status; DROP TABLE orders' }), code: 'invalid_input', field: 'group_count_by' },
  // not an object
  { name: 'null input', input: null, code: 'invalid_input' },
  { name: 'an array', input: [base], code: 'invalid_input' },
  { name: 'a string of SQL', input: 'SELECT * FROM drivers', code: 'invalid_input' },
  { name: 'a number', input: 7, code: 'invalid_input' },
];

const TABLE_FINGERPRINT = () => {
  const out: Record<string, number | undefined> = {};
  for (const t of TABLE_NAMES) {
    const o = run({ table: t, columns: [allowedColumns(t as TableName)[0]], count_only: true });
    out[t] = (o.body as QueryRowsResult).count;
  }
  return JSON.stringify({ sources: executeTool('list_sources', {}, ctx).text, counts: out });
};

describe('AC4 end to end: hostile input to query_rows', () => {
  it('has at least 40 hostile inputs', () => {
    expect(HOSTILE.length).toBeGreaterThanOrEqual(40);
    expect(new Set(HOSTILE.map((h) => h.name)).size).toBe(HOSTILE.length);
  });

  it.each(HOSTILE)('$name is refused with a field-level error', (h) => {
    const o = run(h.input);
    expect(o.isError, o.text).toBe(true);
    expect(o.text).toBe(JSON.stringify(o.body));
    const e = (o.body as ToolErrorBody).error;
    expect(e.code).toBe(h.code);
    expect(e.field).toBe(h.field);
    if (h.message) expect(e.message).toBe(h.message);
    if (h.says) expect(e.message).toContain(h.says);
    // short, one line, and never the denied values themselves
    expect(e.message.length).toBeLessThanOrEqual(310);
    expect(e.message).not.toMatch(/[\r\n]/);
    expect(o.text).not.toMatch(/Driver \d|REF-\d|full_name=|contact_ref=/);
  });

  it('errors that name a field start with that field, except the fixed policy text', () => {
    for (const h of HOSTILE) {
      const e = (run(h.input).body as ToolErrorBody).error;
      if (e.field && e.code === 'invalid_input') expect(e.message.startsWith(e.field), `${h.name}: ${e.message}`).toBe(true);
    }
  });

  it('after the whole batch the data and the sources are exactly as before: nothing was written, nothing else reachable', () => {
    const before = TABLE_FINGERPRINT();
    for (const h of HOSTILE) run(h.input);
    // The queries that are accepted, with hostile values, are also run.
    for (const v of ["x'; DROP TABLE orders; --", "' OR 1=1 --", 'x" ; DELETE FROM skus', '\u0000', '%']) {
      run(q({ where: [{ column: 'status', op: '=', value: v }] }));
      run(q({ where: [{ column: 'status', op: 'like', value: v }] }));
    }
    expect(TABLE_FINGERPRINT()).toBe(before);
    expect(JSON.parse(before).counts.orders).toBe(dataset.tables.orders.length);
  });
});

describe('AC4: values are only bound parameters', () => {
  const rowsFor = (op: string, value: string, column = 'status') => {
    const o = run(q({ where: [{ column, op, value }], limit: 15 }));
    expect(o.isError, o.text).toBe(false);
    return (o.body as QueryRowsResult).rows ?? [];
  };

  it('a control query with a real value finds rows, so the zero results below mean something', () => {
    expect(rowsFor('=', 'delivered').length).toBe(15);
  });

  it.each([
    "delivered' OR '1'='1",
    "x' OR 1=1 --",
    "'; DROP TABLE orders; --",
    "delivered'; SELECT * FROM drivers; --",
    'delivered" OR "1"="1',
    "x' UNION SELECT contact_ref FROM drivers --",
    '\\',
    "delivered\u0000' OR '1'='1",
  ])('the value %j matches nothing and is not an error', (value) => {
    expect(rowsFor('=', value)).toEqual([]);
    expect(rowsFor('!=', value).length).toBe(15); // everything differs from it: it was compared, not executed
  });

  it("a LIKE value with SQL in it is a pattern, not SQL, and returns zero rows", () => {
    expect(rowsFor('like', "%' OR 1=1 --")).toEqual([]);
    expect(rowsFor('like', "x'; DROP TABLE orders")).toEqual([]);
  });

  it('a numeric string is bound as a number for a numeric column, a number as text for a text column', () => {
    const n = dataset.tables.orders.filter((r) => r.item_count === 3).length;
    expect(n).toBeGreaterThan(0);
    const count = (value: string | number, column: string) =>
      (run(q({ count_only: true, where: [{ column, op: '=', value }] })).body as QueryRowsResult).count;
    expect(count('3', 'item_count')).toBe(n);
    expect(count(3, 'item_count')).toBe(n);
    expect(count(3, 'status')).toBe(0);
  });

  it('values never reach the denied table through a union or a subquery: only orders rows ever come back', () => {
    const o = run(q({ where: [{ column: 'status', op: '=', value: "x' UNION SELECT contact_ref, 1, 1, 1, 1, 1 FROM drivers --" }] }));
    expect(o.text).not.toMatch(/REF-\d|Driver \d/);
  });
});

describe('AC4: like caps are exact, not off by one', () => {
  const count = (value: string, column = 'placed_at') => {
    const o = run({ table: 'orders', columns: ['status'], count_only: true, where: [{ column, op: 'like', value }] });
    return { o, count: (o.body as QueryRowsResult).count };
  };

  it('a pattern with exactly 3 wildcards and exactly 40 characters is accepted', () => {
    const p = `2026-03-1%-%:%${'x'.repeat(40 - '2026-03-1%-%:%'.length)}`;
    expect(p.length).toBe(40);
    const { o, count: c } = count(p);
    expect(o.isError, o.text).toBe(false);
    expect(c).toBe(0);
  });

  it('a real pattern works and finds the matching rows', () => {
    const want = dataset.tables.orders.filter((r) => String(r.placed_at).startsWith('2026-03-14')).length;
    expect(want).toBeGreaterThan(0);
    expect(count('2026-03-14%').count).toBe(want);
    expect(count('2026-03-1_T%').count).toBe(want + dataset.tables.orders.filter((r) => String(r.placed_at).startsWith('2026-03-1') && !String(r.placed_at).startsWith('2026-03-14')).length);
    expect(count('2026-03-14T0_:%').count).toBe(
      dataset.tables.orders.filter((r) => /^2026-03-14T0\d:/.test(String(r.placed_at))).length,
    );
  });

  it('41 characters or 4 wildcards are refused, 40 and 3 are not', () => {
    expect(count('a'.repeat(40)).o.isError).toBe(false);
    expect(count('a'.repeat(41)).o.isError).toBe(true);
    expect(count('%a%b%').o.isError).toBe(false);
    expect(count('%a%b%c%').o.isError).toBe(true);
    expect(count('_a_b_').o.isError).toBe(false);
    expect(count('_a_b_c_').o.isError).toBe(true);
  });
});

describe('AC4: nothing that writes or reads past the allowlist is reachable', () => {
  it('no accepted input can name a table or column outside the schema', () => {
    for (const t of TABLE_NAMES) {
      const cols = allowedColumns(t as TableName);
      for (const c of cols) {
        const o = run({ table: t, columns: [c], limit: 1 });
        expect(o.isError, `${t}.${c}: ${o.text}`).toBe(false);
      }
    }
  });

  it('every denied column of every table is refused in every position', () => {
    const cases: Array<[string, string]> = [['drivers', 'full_name'], ['drivers', 'contact_ref']];
    for (const [t, c] of cases) {
      for (const over of [
        { columns: [c] },
        { columns: ['driver_id'], where: [{ column: c, op: 'not_null' }] },
        { columns: ['driver_id'], order_by: { column: c } },
        { columns: ['driver_id'], group_count_by: c },
        { columns: ['driver_id'], count_only: true, where: [{ column: c, op: 'is_null' }] },
      ]) {
        const e = (run({ table: t, ...over }).body as ToolErrorBody).error;
        expect(e.code).toBe('policy_denied');
        expect(e.message).toBe(`Policy: column ${t}.${c} is not queryable`);
      }
    }
  });

  it('the same denied column is refused when it is not the first problem in the input', () => {
    const o = run({ table: 'drivers', columns: ['driver_id'], where: [{ column: 'depot_id', op: '=', value: 'D1' }], group_count_by: 'contact_ref' });
    expect((o.body as ToolErrorBody).error.code).toBe('policy_denied');
  });
});
