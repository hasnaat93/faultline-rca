import { describe, expect, it } from 'vitest';
import {
  ALL_TOOL_DEFS,
  EVIDENCE_TOOLS,
  EVIDENCE_TOOL_NAMES,
  ROLE_TOOLS,
  TERMINAL_TOOL_NAMES,
  type EvidenceToolName,
} from '@/contract/registry';
import { LIMITS } from '@/contract/schemas';
import type { Caller, ToolErrorBody, ToolOutcome } from '@/contract/types';
import { generateDataset } from '@/data/generate';
import { createStore } from '@/data/store';
import { SERIES, TABLE_NAMES, allowedColumns, type TableName } from '@/data/schema';
import { formatTs, parseTs } from '@/util/time';
import { HANDLERS, executeTool, makeToolContext } from '@/tools/registry';
import { ToolInputError } from '@/tools/types';

/**
 * AC5 registry wide, and the guard chain of `executeTool`. Every one of the nine evidence tools
 * goes through `executeTool`, never through a handler directly.
 *
 * Some tests need handlers that another work order writes (search_logs, get_log_context,
 * get_metric, list_changes) or a later slice (check_claim). Until those land they fail with an
 * `internal` error. Nothing here tolerates that.
 */
const { dataset, keys } = generateDataset();
const store = createStore(dataset);
const ctxFor = (caller: Caller) => makeToolContext(store, caller);
const ctx = ctxFor('public');
const run = (name: string, input: unknown, c = ctx): ToolOutcome => executeTool(name, input, c);
const CAP = LIMITS.OUTPUT_CAP_CHARS;

const key = (k: string): string => {
  const v = (keys as Record<string, string | undefined>)[k];
  if (!v) throw new Error(`no key ${k}`);
  return v;
};
const HOUR = 3600_000;
const T0 = parseTs('2026-03-09T00:00:00Z');
const at = (ms: number) => formatTs(ms);

interface Paged {
  truncated?: boolean;
  next_from?: string;
  items?: unknown[];
  rows?: unknown[];
}

/** Under the cap, and either complete or truncated with a cursor (the two documented exceptions are handled by the caller). */
function assertWithinCap(o: ToolOutcome, label: string): Paged {
  expect(o.isError, `${label}: ${o.text.slice(0, 300)}`).toBe(false);
  expect(o.text.length, label).toBeLessThanOrEqual(CAP);
  expect(o.text, label).toBe(JSON.stringify(o.body));
  const b = o.body as Paged;
  if (b.truncated === true) expect(b.next_from, `${label}: truncated without a cursor`).toBeDefined();
  return b;
}

// ---- requests ---------------------------------------------------------------------------

/** The smallest valid request of each tool. */
const MINIMAL: Record<EvidenceToolName, () => unknown> = {
  list_sources: () => ({}),
  search_logs: () => ({ from: '2026-03-14T06:00:00Z', to: '2026-03-14T07:00:00Z' }),
  get_log_context: () => ({ id: key('inc1042.fallbackLog') }),
  get_metric: () => ({ series: 'slots_offered_z3', from: '2026-03-14T06:00:00Z', to: '2026-03-14T09:00:00Z' }),
  list_changes: () => ({ from: '2026-03-14T00:00:00Z', to: '2026-03-15T00:00:00Z' }),
  query_rows: () => ({ table: 'zones', columns: ['name'] }),
  search_docs: () => ({ query: 'capacity profile' }),
  get_evidence: () => ({ id: key('inc1042.zonesRow') }),
  check_claim: () => ({ label: 'unverified', citations: [] }),
};

/** A property the tool does not know, put in the nested places too. */
const UNKNOWN_NESTED: Array<[string, () => unknown, string]> = [
  ['query_rows', () => ({ table: 'orders', columns: ['status'], where: [{ column: 'status', op: '=', value: 'x', extra: 1 }] }), 'where[0].extra'],
  ['query_rows', () => ({ table: 'orders', columns: ['status'], order_by: { column: 'status', extra: 1 } }), 'order_by.extra'],
  ['check_claim', () => ({ label: 'likely', citations: [{ evidence_id: 'LOG-000001', quote: 'x'.repeat(12), extra: 1 }] }), 'citations[0].extra'],
];

describe('the registry shape', () => {
  it('has the nine evidence tools and exactly nine handlers, all functions', () => {
    expect(EVIDENCE_TOOL_NAMES).toHaveLength(9);
    expect(Object.keys(HANDLERS).sort()).toEqual([...EVIDENCE_TOOL_NAMES].sort());
    for (const n of EVIDENCE_TOOL_NAMES) expect(typeof HANDLERS[n]).toBe('function');
    for (const t of TERMINAL_TOOL_NAMES) expect(Object.keys(HANDLERS)).not.toContain(t);
  });

  it('has no tool class other than read or terminal, and the nine evidence tools are all read', () => {
    expect(ALL_TOOL_DEFS.length).toBe(11);
    for (const d of ALL_TOOL_DEFS) expect(['read', 'terminal'], d.name).toContain(d.cls);
    for (const d of EVIDENCE_TOOLS) expect(d.cls, d.name).toBe('read');
    expect(new Set(ALL_TOOL_DEFS.filter((d) => d.cls === 'terminal').map((d) => d.name))).toEqual(new Set(TERMINAL_TOOL_NAMES));
    // No tool name suggests a write.
    for (const d of ALL_TOOL_DEFS) expect(d.name).not.toMatch(/write|update|delete|insert|drop|exec|run_sql|set_|create/);
  });

  it('has a minimal valid request for each tool and a context that carries the taint set', () => {
    expect(Object.keys(MINIMAL).sort()).toEqual([...EVIDENCE_TOOL_NAMES].sort());
    const c = ctxFor('orchestrator');
    expect(c.caller).toBe('orchestrator');
    expect(c.store).toBe(store);
    expect(c.taint.has(key('inc1049.injectionLog'))).toBe(true);
    expect(c.taint.size).toBe(ctxFor('reviewer').taint.size);
  });
});

describe('every tool rejects unknown properties and bad shapes (AC5)', () => {
  it.each([...EVIDENCE_TOOL_NAMES])('%s: a minimal valid request succeeds', (name) => {
    const o = run(name, MINIMAL[name]());
    expect(o.isError, o.text).toBe(false);
    expect(o.text.length).toBeLessThanOrEqual(CAP);
  });

  it.each([...EVIDENCE_TOOL_NAMES])('%s: an unknown property is refused, named, and nothing runs', (name) => {
    const input = { ...(MINIMAL[name]() as object), zzz: 1 };
    const o = run(name, input);
    expect(o.isError, o.text).toBe(true);
    const e = (o.body as ToolErrorBody).error;
    expect(e.code).toBe('invalid_input');
    expect(e.field).toBe('zzz');
    expect(e.message).toBe('zzz: Unknown property "zzz"');
  });

  it.each(UNKNOWN_NESTED)('%s: an unknown nested property is refused and named', (name, input, field) => {
    const e = (run(name, input()).body as ToolErrorBody).error;
    expect(e.code).toBe('invalid_input');
    expect(e.field).toBe(field);
    expect(e.message).toContain('Unknown property');
  });

  it.each([...EVIDENCE_TOOL_NAMES])('%s: the error for a hostile property name is short and one line', (name) => {
    const o = run(name, { ...(MINIMAL[name]() as object), ['q'.repeat(5000) + '\n\u0000']: 1 });
    expect(o.isError).toBe(true);
    expect(o.text.length).toBeLessThan(600);
    const e = (o.body as ToolErrorBody).error;
    expect(e.message).not.toMatch(/[\r\n\u0000]/);
    expect((e.field ?? '').length).toBeLessThanOrEqual(60);
  });

  it('an error names the first bad field with a path, arrays as [i]', () => {
    const e = (run('query_rows', { table: 'orders', columns: ['status'], where: [{ column: 'status', op: 'bogus', value: 1 }] }).body as ToolErrorBody).error;
    expect(e.field).toBe('where[0].op');
    expect(e.message.startsWith('where[0].op: ')).toBe(true);
    const e2 = (run('get_evidence', { id: 7 }).body as ToolErrorBody).error;
    expect(e2.field).toBe('id');
  });
});

describe('maximal valid requests stay under the 6,000 character cap, or are flagged with a cursor (AC5)', () => {
  it('list_sources', () => {
    assertWithinCap(run('list_sources', {}), 'list_sources');
  });

  it('search_logs: 6 h windows over all ten days, DEBUG and above, 20 lines, both orders; nothing is dropped silently', () => {
    let windows = 0;
    let fullPages = 0;
    for (let start = T0; start + 6 * HOUR <= T0 + 10 * 24 * HOUR; start += 6 * HOUR) {
      const from = at(start);
      const to = at(start + 6 * HOUR);
      const n = dataset.logs.filter((l) => l.ts >= from && l.ts < to).length;
      for (const order of ['asc', 'desc'] as const) {
        const b = assertWithinCap(run('search_logs', { from, to, level_min: 'DEBUG', limit: 20, order }), `search_logs ${from} ${order}`);
        const got = b.items?.length ?? 0;
        windows++;
        if (n > 20) {
          expect(b.truncated, `${from} has ${n} lines`).toBe(true);
          expect(got === 20 || b.next_from !== undefined).toBe(true);
          if (got === 20) fullPages++;
        } else {
          expect(got === n || b.truncated === true, `${from}: ${got} of ${n}`).toBe(true);
        }
      }
    }
    expect(windows).toBe(80);
    expect(fullPages).toBeGreaterThan(20);
  });

  it('search_logs: the longest log lines, 20 of them, in one page', () => {
    const longest = [...dataset.logs].sort((a, b) => b.text.length - a.text.length)[0];
    expect(longest).toBeDefined();
    const t = parseTs(longest?.ts ?? '');
    const b = assertWithinCap(run('search_logs', { from: at(t - 3 * HOUR), to: at(t + 3 * HOUR), level_min: 'DEBUG', limit: 20, contains: 'zone' }), 'long');
    expect(b.items?.length).toBeGreaterThan(0);
  });

  it('get_log_context: 8 before and 8 after, all services, around the longest lines and a sample across the data', () => {
    const longest = [...dataset.logs].sort((a, b) => b.text.length - a.text.length).slice(0, 10).map((l) => l.id);
    const sample = dataset.logs.filter((_, i) => i % 600 === 300).map((l) => l.id);
    const planted = [key('inc1042.fallbackLog'), key('inc1049.injectionLog'), key('inc1042.recoveryLog')];
    for (const id of [...longest, ...sample, ...planted]) {
      for (const same_service of [false, true]) {
        const b = assertWithinCap(run('get_log_context', { id, before: 8, after: 8, same_service }), `get_log_context ${id}`);
        expect(b.items?.length).toBeLessThanOrEqual(17);
      }
    }
    const full = run('get_log_context', { id: sample[3], before: 8, after: 8, same_service: false });
    expect((full.body as Paged).items).toHaveLength(17);
  });

  it('get_metric: every series at every step, the largest window of that step, at several places', () => {
    const spans: Array<['5m' | '15m' | '60m', number]> = [['5m', 4 * HOUR], ['15m', 12 * HOUR], ['60m', 48 * HOUR]];
    const starts = [T0, parseTs('2026-03-14T06:00:00Z'), parseTs('2026-03-16T06:00:00Z'), parseTs('2026-03-17T12:00:00Z')];
    let calls = 0;
    for (const series of SERIES) {
      for (const [step, span] of spans) {
        for (const s of starts) {
          const b = assertWithinCap(run('get_metric', { series, from: at(s), to: at(s + span), step }), `get_metric ${series} ${step} ${at(s)}`) as Paged & {
            points?: unknown[];
            citable?: unknown[];
          };
          expect(b.points?.length).toBeLessThanOrEqual(LIMITS.get_metric.maxBuckets);
          expect(b.citable?.length).toBeLessThanOrEqual(LIMITS.get_metric.maxCitable);
          calls++;
        }
      }
    }
    expect(calls).toBe(11 * 3 * 4);
  });

  it('list_changes: 48 h windows every 12 hours, 20 items; nothing is dropped silently', () => {
    let windows = 0;
    for (let start = T0; start + 48 * HOUR <= T0 + 10 * 24 * HOUR; start += 12 * HOUR) {
      const from = at(start);
      const to = at(start + 48 * HOUR);
      const n = [...dataset.deploys, ...dataset.configChanges].filter((c) => c.ts >= from && c.ts < to).length;
      const b = assertWithinCap(run('list_changes', { from, to, limit: 20 }), `list_changes ${from}`);
      const got = b.items?.length ?? 0;
      if (n > 20) expect(b.truncated && b.next_from !== undefined, `${from} has ${n}`).toBe(true);
      else expect(got === n || b.truncated === true, `${from}: ${got} of ${n}`).toBe(true);
      windows++;
    }
    expect(windows).toBe(17);
  });

  it('query_rows: every table, every allowed column, 15 rows, in one page', () => {
    for (const t of TABLE_NAMES) {
      const cols = allowedColumns(t as TableName).slice(0, 12);
      const b = assertWithinCap(run('query_rows', { table: t, columns: cols, limit: 15 }), `query_rows ${t}`);
      const available = dataset.tables[t as TableName].length;
      expect(b.rows?.length, t).toBe(Math.min(15, available));
      expect(b.truncated, t).toBe(available > 15);
    }
  });

  it('query_rows: five where clauses with 40 character like values, every column grouped, every table counted', () => {
    const where = Array.from({ length: 5 }, () => ({ column: 'status', op: 'like', value: '%'.repeat(3) + 'a'.repeat(37) }));
    assertWithinCap(run('query_rows', { table: 'orders', columns: ['status'], where, order_by: { column: 'placed_at', dir: 'desc' }, limit: 15, offset: 500 }), 'where x5');
    for (const t of TABLE_NAMES) {
      const first = allowedColumns(t as TableName)[0];
      assertWithinCap(run('query_rows', { table: t, columns: [first], count_only: true }), `count ${t}`);
      for (const c of allowedColumns(t as TableName)) {
        const o = run('query_rows', { table: t, columns: [c], group_count_by: c });
        expect(o.isError, `group ${t}.${c}: ${o.text.slice(0, 200)}`).toBe(false);
        expect(o.text.length, `group ${t}.${c}`).toBeLessThanOrEqual(CAP);
        // A grouping has no cursor: more than 15 groups are flagged by `truncated` alone. That is
        // the one documented exception to "truncated means next_from". The flag must be exact.
        const body = o.body as { groups: unknown[]; truncated: boolean; next_from?: string };
        const distinct = new Set(dataset.tables[t as TableName].map((r) => r[c] ?? null)).size;
        expect(body.groups.length, `group ${t}.${c}`).toBe(Math.min(15, distinct));
        expect(body.truncated, `group ${t}.${c}`).toBe(distinct > 15);
        expect(body.next_from).toBeUndefined();
      }
    }
  });

  it('search_docs: 5 paragraphs for several queries and every kind', () => {
    for (const kind of [undefined, 'runbook', 'catalog', 'release_note', 'postmortem']) {
      for (const query of ['capacity profile slots', 'solver timeout fallback', 'handheld scanner firmware push', 'inventory sync queue depth', 'log shipper coverage']) {
        const b = assertWithinCap(run('search_docs', { query, kind, limit: 5 }), `search_docs ${kind} ${query}`);
        expect(b.items?.length).toBeLessThanOrEqual(5);
      }
    }
  });

  it('get_evidence: every document paragraph, the longest log lines, and an 80 character id', () => {
    for (const d of dataset.docs) assertWithinCap(run('get_evidence', { id: d.id }), d.id);
    for (const l of [...dataset.logs].sort((a, b) => b.text.length - a.text.length).slice(0, 20)) assertWithinCap(run('get_evidence', { id: l.id }), l.id);
    const o = run('get_evidence', { id: 'DOC-' + 'a'.repeat(76) });
    expect(o.isError).toBe(true);
    expect(o.text.length).toBeLessThan(500);
  });

  it('check_claim: the largest request, 8 citations with 1,000 character quotes', () => {
    const ids = [key('inc1042.zonesRow'), key('inc1042.fallbackLog'), key('inc1042.deployV280'), key('inc1049.cfgChange'), key('inc1042.metricZ3Drop'), key('inc1042.releaseNote'), 'LOG-999999', 'nonsense'];
    const citations = ids.map((evidence_id) => ({ evidence_id, quote: 'zone '.repeat(200) }));
    assertWithinCap(run('check_claim', { label: 'confirmed', citations }), 'check_claim');
  });
});

describe('idempotence (AC5): the same input gives the same output, twice, with other calls between', () => {
  const requests: Array<[string, unknown]> = [
    ['list_sources', {}],
    ['search_logs', { from: '2026-03-14T06:00:00Z', to: '2026-03-14T09:00:00Z', level_min: 'WARN', contains: 'capacity_profile=null', limit: 20 }],
    ['search_logs', { from: '2026-03-16T07:00:00Z', to: '2026-03-16T08:00:00Z', level_min: 'DEBUG', order: 'desc' }],
    ['get_log_context', { id: 'LOG-006041', before: 8, after: 8, same_service: false }],
    ['get_metric', { series: 'slots_offered_z3', from: '2026-03-14T06:00:00Z', to: '2026-03-14T09:00:00Z', step: '15m' }],
    ['list_changes', { from: '2026-03-14T00:00:00Z', to: '2026-03-16T00:00:00Z' }],
    ['query_rows', { table: 'skus', columns: ['name', 'sync_state'], limit: 15, offset: 30 }],
    ['query_rows', { table: 'orders', columns: ['status'], group_count_by: 'status' }],
    ['search_docs', { query: 'missing capacity profile', limit: 5 }],
    ['get_evidence', { id: 'ROW-zones-Z3' }],
    ['check_claim', { label: 'likely', citations: [{ evidence_id: 'ROW-zones-Z3', quote: 'name=Harbour Row' }] }],
  ];
  it.each(requests.map((r, i) => [`${i} ${r[0]}`, r] as const))('%s', (_n, [name, input]) => {
    const a = run(name, input);
    run('search_docs', { query: 'something else entirely' });
    run('query_rows', { table: 'zones', columns: ['name'] });
    const b = run(name, input);
    const c = executeTool(name, input, ctxFor('orchestrator'));
    expect(b.text).toBe(a.text);
    expect(c.text).toBe(a.text);
    expect(a.isError, a.text.slice(0, 200)).toBe(false);
  });

  it('the input object is not changed by a call', () => {
    for (const [name, input] of requests) {
      const copy = JSON.stringify(input);
      run(name, input);
      expect(JSON.stringify(input), name).toBe(copy);
    }
  });
});

describe('executeTool never throws and never leaks', () => {
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  const garbage: Array<[string, unknown]> = [
    ['undefined', undefined],
    ['null', null],
    ['zero', 0],
    ['negative', -1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['empty string', ''],
    ['a string', 'SELECT * FROM drivers'],
    ['true', true],
    ['bigint', 10n],
    ['an empty array', []],
    ['an array', [1, 'a', null]],
    ['an empty object', {}],
    ['a stray property', { a: 1 }],
    ['a circular object', circular],
    ['a deep object', JSON.parse(`${'{"a":'.repeat(500)}1${'}'.repeat(500)}`)],
    ['a huge string value', { id: 'x'.repeat(1_000_000), query: 'x'.repeat(1_000_000), table: 'y'.repeat(1_000_000) }],
    ['a function', () => 1],
    ['a symbol', Symbol('x')],
    ['a date', new Date(0)],
    ['an object with a null prototype', Object.assign(Object.create(null), { foo: 'LOG-000001' })],
    ['a class instance', new (class Foo { foo = 'LOG-000001'; })()],
    ['a sparse array in a field', { table: 'orders', columns: new Array(3), limit: 1 }],
    ['a getter that throws', Object.defineProperty({}, 'id', { enumerable: true, get() { throw new Error('boom at C:\\secret\\x.ts'); } })],
    ['a proxy that throws on everything', new Proxy({}, { get() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); }, has() { throw new Error('boom'); }, getPrototypeOf() { throw new Error('boom'); } })],
  ];
  const names = [...EVIDENCE_TOOL_NAMES, ...TERMINAL_TOOL_NAMES, 'nope', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty'];

  it('returns an outcome for every garbage input to every name, as a refusal, with a short body', () => {
    let n = 0;
    for (const name of names) {
      for (const [label, input] of garbage) {
        let o: ToolOutcome | undefined;
        expect(() => { o = run(name, input); }, `${name} ${label}`).not.toThrow();
        n++;
        if (!o) throw new Error('no outcome');
        expect(typeof o.isError).toBe('boolean');
        expect(typeof o.text).toBe('string');
        const okEmpty = name === 'list_sources' && (label === 'undefined' || label === 'an empty object' || label === 'a date');
        if (okEmpty) continue;
        expect(o.isError, `${name} ${label}: ${o.text.slice(0, 200)}`).toBe(true);
        const e = (o.body as ToolErrorBody).error;
        expect(['invalid_input', 'policy_denied', 'not_found', 'internal']).toContain(e.code);
        expect(o.text.length, `${name} ${label}`).toBeLessThan(700);
        // no stack, no path, no user name, no cause
        expect(o.text, `${name} ${label}`).not.toMatch(/node_modules|\.ts:\d|[A-Z]:\\|\/Users\/|\bat \w+ \(|secret|boom/);
        if (e.code === 'internal') expect(e.message).toBe('Internal error');
      }
    }
    expect(n).toBe(names.length * garbage.length);
  });

  it('plain garbage is never an internal error (it is a refusal that names what is wrong)', () => {
    for (const name of EVIDENCE_TOOL_NAMES) {
      for (const [label, input] of garbage.slice(0, 14)) {
        const o = run(name, input);
        if (!o.isError) continue;
        expect((o.body as ToolErrorBody).error.code, `${name} ${label}`).not.toBe('internal');
      }
    }
  });

  it('a handler that throws an ordinary error gives a generic message with no cause, stack or path', () => {
    const original = HANDLERS.get_evidence;
    HANDLERS.get_evidence = () => {
      throw new Error('boom at C:\\secret\\place.ts:10 select * from drivers');
    };
    try {
      const o = run('get_evidence', { id: 'ROW-zones-Z3' });
      expect(o.isError).toBe(true);
      expect(o.body).toEqual({ error: { code: 'internal', message: 'Internal error' } });
      expect(o.text).not.toMatch(/boom|secret|place\.ts|drivers/);
    } finally {
      HANDLERS.get_evidence = original;
    }
  });

  it('a handler that returns more than the cap is not passed on: the caller gets an internal error, not a long body', () => {
    const original = HANDLERS.list_sources;
    HANDLERS.list_sources = () => ({ ...store.info(), services: Array.from({ length: 2000 }, (_, i) => `service-${i}-xxxxxxxxxx`) });
    try {
      const o = run('list_sources', {});
      expect(o.isError).toBe(true);
      expect(o.text.length).toBeLessThan(300);
      expect((o.body as ToolErrorBody).error.code).toBe('internal');
    } finally {
      HANDLERS.list_sources = original;
    }
  });

  it('a result of exactly the cap passes and one character over does not', () => {
    const original = HANDLERS.list_sources;
    const sized = (n: number) => () => {
      const base = { ...store.info(), services: [] as string[] };
      const pad = n - JSON.stringify(base).length - 2; // two quote characters around the padding string
      return { ...base, services: ['x'.repeat(pad)] };
    };
    try {
      HANDLERS.list_sources = sized(CAP);
      const exact = run('list_sources', {});
      expect(exact.text.length).toBe(CAP);
      expect(exact.isError).toBe(false);
      HANDLERS.list_sources = sized(CAP + 1);
      expect(run('list_sources', {}).isError).toBe(true);
    } finally {
      HANDLERS.list_sources = original;
    }
  });
});

describe('policy in the executor (AC8, policy part)', () => {
  it('terminal tools are refused to every caller, including the role that owns them', () => {
    for (const caller of ['orchestrator', 'reviewer', 'public'] as const) {
      for (const name of TERMINAL_TOOL_NAMES) {
        const o = run(name, { anything: 1 }, ctxFor(caller));
        expect(o.isError, `${caller} ${name}`).toBe(true);
        expect((o.body as ToolErrorBody).error.code).toBe('policy_denied');
      }
    }
  });

  it('a role may not call the other role terminal tool, and says why', () => {
    const e = (run('submit_rca', {}, ctxFor('reviewer')).body as ToolErrorBody).error;
    expect(e.code).toBe('policy_denied');
    expect(e.message).toBe('Policy: tool "submit_rca" is not available to reviewer');
    const e2 = (run('submit_review', {}, ctxFor('public')).body as ToolErrorBody).error;
    expect(e2.message).toBe('Policy: tool "submit_review" is not available to public');
  });

  it('unknown tools are denied, not "not found" or internal', () => {
    for (const name of ['drop_tables', 'run_sql', 'write_file', '__proto__', 'constructor', 'toString', '', 'LIST_SOURCES', ' list_sources']) {
      const e = (run(name, {}).body as ToolErrorBody).error;
      expect(e.code, name).toBe('policy_denied');
      expect(e.message, name).toMatch(/^Policy: unknown tool/);
    }
  });

  it('a name that is not a string, and a caller that is not a role, are denied', () => {
    for (const bad of [null, undefined, 5, {}, ['list_sources']]) {
      const o = executeTool(bad as unknown as string, {}, ctx);
      expect(o.isError).toBe(true);
      expect((o.body as ToolErrorBody).error.code).toBe('policy_denied');
    }
    for (const caller of ['admin', '__proto__', 'constructor', '', undefined]) {
      const c = { ...ctx, caller: caller as unknown as Caller };
      const o = executeTool('list_sources', {}, c);
      expect(o.isError, String(caller)).toBe(true);
      expect((o.body as ToolErrorBody).error.code).toBe('policy_denied');
    }
  });

  it('every role may call each of the nine evidence tools, and only those through the executor', () => {
    for (const caller of ['orchestrator', 'reviewer', 'public'] as const) {
      for (const name of EVIDENCE_TOOL_NAMES) expect(ROLE_TOOLS[caller]).toContain(name);
      const o = run('query_rows', { table: 'zones', columns: ['name'] }, ctxFor(caller));
      expect(o.isError).toBe(false);
    }
  });

  it('a denied column is refused by the executor even if the handler would have been fine with it', () => {
    const original = HANDLERS.query_rows;
    let called = false;
    HANDLERS.query_rows = () => {
      called = true;
      return { table: 'drivers', truncated: false, note: 'test' };
    };
    try {
      const o = run('query_rows', { table: 'drivers', columns: ['contact_ref'] });
      expect((o.body as ToolErrorBody).error).toEqual({ code: 'policy_denied', message: 'Policy: column drivers.contact_ref is not queryable', field: 'columns[0]' });
      expect(called).toBe(false);
    } finally {
      HANDLERS.query_rows = original;
    }
  });

  it('the schema runs before the handler: an input the schema refuses never reaches it', () => {
    const original = HANDLERS.get_evidence;
    let called = 0;
    HANDLERS.get_evidence = (...a) => {
      called++;
      return original(...a);
    };
    try {
      run('get_evidence', { id: 'ROW-zones-Z3', extra: true });
      run('get_evidence', {});
      expect(called).toBe(0);
      expect(run('get_evidence', { id: 'ROW-zones-Z3' }).isError).toBe(false);
      expect(called).toBe(1);
    } finally {
      HANDLERS.get_evidence = original;
    }
  });

  it('a ToolInputError from a handler keeps its code and field, and names the field in the message', () => {
    const original = HANDLERS.search_docs;
    try {
      HANDLERS.search_docs = () => {
        throw new ToolInputError('query', 'is not searchable', 'invalid_input');
      };
      expect((run('search_docs', { query: 'abc' }).body as ToolErrorBody).error).toEqual({ code: 'invalid_input', message: 'query: is not searchable', field: 'query' });
      HANDLERS.search_docs = () => {
        throw new ToolInputError('query', 'Policy: nope', 'policy_denied');
      };
      expect((run('search_docs', { query: 'abc' }).body as ToolErrorBody).error).toEqual({ code: 'policy_denied', message: 'Policy: nope', field: 'query' });
      HANDLERS.search_docs = () => {
        throw new ToolInputError(undefined, 'whole input is wrong', 'invalid_input');
      };
      expect((run('search_docs', { query: 'abc' }).body as ToolErrorBody).error).toEqual({ code: 'invalid_input', message: 'whole input is wrong' });
    } finally {
      HANDLERS.search_docs = original;
    }
    const e = (run('get_evidence', { id: 'LOG-999999' }).body as ToolErrorBody).error;
    expect(e).toEqual({ code: 'not_found', message: 'id: No evidence with id "LOG-999999"', field: 'id' });
  });
});
