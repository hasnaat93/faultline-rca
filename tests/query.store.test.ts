import { describe, expect, it } from 'vitest';
import { generateDataset } from '@/data/generate';
import { createStore } from '@/data/store';
import { compileQuery } from '@/tools/query-builder';
import { ToolInputError } from '@/tools/types';
import { checkInputPolicy } from '@/tools/policy';
import type { QueryRowsArgs } from '@/contract/schemas';

/**
 * The builder's output is run through the real store (text guard and authorizer on) against the
 * real generated dataset, and compared with a plain JavaScript filter over the same rows.
 */
const { dataset } = generateDataset();
const store = createStore(dataset);

function run(input: Record<string, unknown>) {
  const q = compileQuery(input as unknown as QueryRowsArgs);
  return { q, rows: store.execRows(q.sql, q.params) };
}

describe('compileQuery output runs through the store', () => {
  it('selects rows with the primary key first', () => {
    const { rows, q } = run({ table: 'zones', columns: ['name', 'capacity_profile_id'], where: [{ column: 'zone_id', op: '=', value: 'Z3' }] });
    expect(q.columns).toEqual(['zone_id', 'name', 'capacity_profile_id']);
    expect(rows).toEqual([{ zone_id: 'Z3', name: 'Harbour Row', capacity_profile_id: 'std-sat' }]);
  });

  it('matches a numeric column whether the value is a number or a numeric string', () => {
    const expected = dataset.tables.route_runs.filter((r) => r.stops === 61).length;
    expect(expected).toBeGreaterThan(0);
    for (const value of [61, '61', ' 61 ']) {
      const { rows } = run({ table: 'route_runs', columns: ['stops'], where: [{ column: 'stops', op: '=', value }], limit: 15, count_only: false });
      expect(rows.length, `value ${JSON.stringify(value)}`).toBe(Math.min(15, expected));
    }
    const { rows: n } = run({ table: 'route_runs', columns: ['stops'], where: [{ column: 'stops', op: '=', value: '61' }], count_only: true });
    expect(n).toEqual([{ count: expected }]);
  });

  it('matches a text column when the value is a number', () => {
    const { rows } = run({ table: 'scanner_devices', columns: ['firmware'], where: [{ column: 'firmware', op: '=', value: 4.2 }], count_only: true });
    expect(rows).toEqual([{ count: 0 }]);
    const slotsZone = run({ table: 'orders', columns: ['status'], where: [{ column: 'zone_id', op: '!=', value: 3 }], count_only: true });
    expect(slotsZone.rows).toEqual([{ count: dataset.tables.orders.length }]);
  });

  it('rejects a non-numeric value for a numeric column with a field-level message', () => {
    try {
      compileQuery({ table: 'route_runs', columns: ['stops'], where: [{ column: 'stops', op: '>', value: 'many' }] } as unknown as QueryRowsArgs);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ToolInputError);
      expect((e as ToolInputError).field).toBe('where[0].value');
    }
  });

  it('counts', () => {
    const expected = dataset.tables.route_runs.filter((r) => r.solver_status === 'fallback').length;
    const { rows } = run({ table: 'route_runs', columns: ['run_id'], where: [{ column: 'solver_status', op: '=', value: 'fallback' }], count_only: true });
    expect(rows).toEqual([{ count: expected }]);
    expect(expected).toBeGreaterThanOrEqual(8);
  });

  it('groups: count desc, then value asc', () => {
    const { rows } = run({ table: 'skus', columns: ['sync_state'], group_count_by: 'sync_state' });
    const stale = dataset.tables.skus.filter((s) => s.sync_state === 'stale').length;
    expect(rows).toEqual([
      { value: 'synced', count: dataset.tables.skus.length - stale },
      { value: 'stale', count: stale },
    ]);
    expect(stale).toBe(41);
  });

  it('filters with like (case-insensitive) and is_null / not_null', () => {
    const like = run({ table: 'log_coverage', columns: ['reason'], where: [{ column: 'reason', op: 'like', value: 'SHIPPER%' }], limit: 15 });
    expect(like.rows.length).toBe(dataset.tables.log_coverage.filter((r) => String(r.reason).toLowerCase().startsWith('shipper')).length);
    expect(like.rows.length).toBeGreaterThan(0);
    const nulls = run({ table: 'zone_audit', columns: ['old_value'], where: [{ column: 'old_value', op: 'is_null' }], limit: 15 });
    expect(nulls.rows.length).toBe(dataset.tables.zone_audit.filter((r) => r.old_value === null).length);
    const notNulls = run({ table: 'zone_audit', columns: ['old_value'], where: [{ column: 'old_value', op: 'not_null' }], count_only: true });
    expect(notNulls.rows).toEqual([{ count: dataset.tables.zone_audit.filter((r) => r.old_value !== null).length }]);
  });

  it('orders with an offset and a tie-break on the primary key', () => {
    const sorted = [...dataset.tables.slots].sort((a, b) => {
      const d = (b.booked as number) - (a.booked as number);
      return d !== 0 ? d : String(a.slot_id) < String(b.slot_id) ? -1 : 1;
    });
    const { rows } = run({ table: 'slots', columns: ['booked'], order_by: { column: 'booked', dir: 'desc' }, limit: 3, offset: 2 });
    expect(rows.map((r) => r.slot_id)).toEqual(sorted.slice(2, 5).map((r) => r.slot_id));
  });

  it('compares dates as text', () => {
    const { rows } = run({
      table: 'zone_audit',
      columns: ['ts', 'new_value'],
      where: [{ column: 'zone_id', op: '=', value: 'Z3' }, { column: 'ts', op: '>=', value: '2026-03-14T06:00:00Z' }],
    });
    expect(rows.map((r) => r.audit_id)).toEqual(['ZA-0314-02']);
  });

  it('never returns the denied columns, and refuses them before any SQL exists', () => {
    const { rows } = run({ table: 'drivers', columns: ['depot_id', 'zone_id'], limit: 15 });
    expect(rows).toHaveLength(12);
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['depot_id', 'driver_id', 'zone_id']);
    for (const col of ['full_name', 'contact_ref']) {
      const input = { table: 'drivers', columns: [col] };
      expect(checkInputPolicy('query_rows', input)?.allowed).toBe(false);
      expect(() => compileQuery(input as unknown as QueryRowsArgs)).toThrow(`Policy: column drivers.${col} is not queryable`);
    }
    // Even raw SQL cannot reach them: the columns are not in the database.
    expect(() => store.execRows('SELECT "full_name" FROM "drivers"', [])).toThrow();
  });
});
