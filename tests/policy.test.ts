import { describe, expect, it } from 'vitest';
import { decide } from '@/contract/policy';
import { ALL_TOOL_DEFS, EVIDENCE_TOOL_NAMES, ROLE_TOOLS, TERMINAL_FOR_ROLE, specsForRole } from '@/contract/registry';
import { compileQuery } from '@/tools/query-builder';
import { checkInputPolicy } from '@/tools/policy';
import { ToolInputError } from '@/tools/types';
import { TABLES, TABLE_NAMES } from '@/data/schema';
import type { QueryRowsArgs } from '@/contract/schemas';

const DENIED = 'Policy: column drivers.contact_ref is not queryable';

function qr(over: Record<string, unknown>): Record<string, unknown> {
  return { table: 'drivers', columns: ['driver_id'], limit: 10, offset: 0, ...over };
}

describe('checkInputPolicy: denied columns in query_rows', () => {
  it('denies a denied column in columns', () => {
    const d = checkInputPolicy('query_rows', qr({ columns: ['driver_id', 'contact_ref'] }));
    expect(d).toEqual({ allowed: false, reason: DENIED });
  });

  it('denies in where, order_by and group_count_by', () => {
    expect(checkInputPolicy('query_rows', qr({ where: [{ column: 'zone_id', op: '=', value: 'Z2' }, { column: 'contact_ref', op: 'is_null' }] }))?.allowed).toBe(false);
    expect(checkInputPolicy('query_rows', qr({ order_by: { column: 'full_name', dir: 'asc' } }))).toEqual({
      allowed: false,
      reason: 'Policy: column drivers.full_name is not queryable',
    });
    expect(checkInputPolicy('query_rows', qr({ group_count_by: 'contact_ref' }))).toEqual({ allowed: false, reason: DENIED });
  });

  it('denies with count_only too', () => {
    expect(checkInputPolicy('query_rows', qr({ count_only: true, where: [{ column: 'full_name', op: 'like', value: 'A%' }] }))?.allowed).toBe(false);
  });

  it('is not fooled by case, spaces or a table prefix', () => {
    expect(checkInputPolicy('query_rows', qr({ columns: ['DRIVERS.Contact_Ref'] }))).toEqual({ allowed: false, reason: DENIED });
    expect(checkInputPolicy('query_rows', qr({ columns: ['  contact_ref '] }))).toEqual({ allowed: false, reason: DENIED });
    expect(checkInputPolicy('query_rows', qr({ columns: ['drivers.full_name'] }))?.allowed).toBe(false);
  });

  it('checks every table when the table is missing or invalid', () => {
    expect(checkInputPolicy('query_rows', { columns: ['contact_ref'] })?.allowed).toBe(false);
    expect(checkInputPolicy('query_rows', { table: 'nope', columns: ['full_name'] })?.allowed).toBe(false);
  });

  it('allows the queryable columns of drivers and every column of other tables', () => {
    expect(checkInputPolicy('query_rows', qr({ columns: ['driver_id', 'depot_id', 'zone_id'], order_by: { column: 'zone_id', dir: 'asc' } }))).toBeNull();
    for (const t of TABLE_NAMES) {
      const cols = TABLES[t].columns.filter((c) => !TABLES[t].denied.includes(c));
      expect(checkInputPolicy('query_rows', { table: t, columns: cols })).toBeNull();
    }
  });

  it('never throws on malformed input and leaves the schema to reject it', () => {
    for (const bad of [null, undefined, 5, 'x', [], { columns: 5 }, { columns: [null, {}, 3] }, { where: [null, 4, 'x'] }, { order_by: 'contact_ref' }]) {
      expect(() => checkInputPolicy('query_rows', bad)).not.toThrow();
      expect(checkInputPolicy('query_rows', bad)).toBeNull();
    }
  });

  it('is harmless for every other tool, whatever the input', () => {
    for (const name of [...EVIDENCE_TOOL_NAMES.filter((n) => n !== 'query_rows'), 'submit_rca', 'submit_review', 'unknown_tool']) {
      expect(checkInputPolicy(name, { columns: ['contact_ref'], query: 'full_name', id: 'drivers.contact_ref' })).toBeNull();
    }
  });

  it('agrees with the query builder: whatever the policy denies, the builder also refuses, with the same message', () => {
    const cases = [
      qr({ columns: ['driver_id', 'contact_ref'] }),
      qr({ where: [{ column: 'full_name', op: 'not_null' }] }),
      qr({ order_by: { column: 'contact_ref', dir: 'desc' } }),
      qr({ group_count_by: 'full_name' }),
    ];
    for (const c of cases) {
      const decision = checkInputPolicy('query_rows', c);
      expect(decision?.allowed).toBe(false);
      try {
        compileQuery(c as unknown as QueryRowsArgs);
        throw new Error('builder accepted a denied column');
      } catch (e) {
        expect(e).toBeInstanceOf(ToolInputError);
        expect((e as ToolInputError).code).toBe('policy_denied');
        expect((e as ToolInputError).message).toBe(decision?.reason);
      }
    }
  });
});

describe('role and tool policy (src/contract)', () => {
  it('the registry has no tool class other than read or terminal', () => {
    expect(ALL_TOOL_DEFS.length).toBe(11);
    for (const t of ALL_TOOL_DEFS) expect(['read', 'terminal']).toContain(t.cls);
    // No write-shaped tool names either.
    for (const t of ALL_TOOL_DEFS) expect(t.name).not.toMatch(/^(write|update|delete|insert|create|exec|run|restart|apply|set)_/);
  });

  it('only the two terminal tools are terminal', () => {
    expect(ALL_TOOL_DEFS.filter((t) => t.cls === 'terminal').map((t) => t.name).sort()).toEqual(['submit_rca', 'submit_review']);
  });

  it('the reviewer cannot call submit_rca and the orchestrator cannot call submit_review', () => {
    const r = decide('reviewer', 'submit_rca');
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain('submit_rca');
    expect(decide('orchestrator', 'submit_review').allowed).toBe(false);
    expect(decide('orchestrator', 'submit_rca')).toEqual({ allowed: true });
    expect(decide('reviewer', 'submit_review')).toEqual({ allowed: true });
  });

  it('the public caller has the nine evidence tools and no terminal tool', () => {
    for (const n of EVIDENCE_TOOL_NAMES) expect(decide('public', n).allowed).toBe(true);
    expect(decide('public', 'submit_rca').allowed).toBe(false);
    expect(decide('public', 'submit_review').allowed).toBe(false);
    expect(specsForRole('orchestrator').map((s) => s.name)).toContain('submit_rca');
    expect(specsForRole('orchestrator').map((s) => s.name)).not.toContain('submit_review');
    expect(specsForRole('reviewer').map((s) => s.name)).not.toContain('submit_rca');
  });

  it('denies unknown tools for every caller, including look-alikes', () => {
    for (const caller of ['orchestrator', 'reviewer', 'public'] as const) {
      for (const name of ['run_sql', 'write_file', 'restart_service', 'query_rows ', 'QUERY_ROWS', '', 'submit_rca2', '__proto__', 'constructor', 'toString']) {
        const d = decide(caller, name);
        expect(d.allowed, `${caller}:${JSON.stringify(name)}`).toBe(false);
        expect(d.reason).toMatch(/^Policy: /);
      }
    }
  });

  it('each role has exactly one terminal tool and the nine evidence tools', () => {
    for (const role of ['orchestrator', 'reviewer'] as const) {
      expect(ROLE_TOOLS[role]).toHaveLength(10);
      expect(ROLE_TOOLS[role]).toContain(TERMINAL_FOR_ROLE[role]);
      for (const n of EVIDENCE_TOOL_NAMES) expect(ROLE_TOOLS[role]).toContain(n);
    }
  });
});
