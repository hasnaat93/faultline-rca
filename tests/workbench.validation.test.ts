import { describe, expect, it } from 'vitest';
import { classifyResponse, retryText } from '@/app/tools-ui/api-client';
import {
  TAB_IDS,
  TOOL_NAMES,
  buildRequest,
  columnsFor,
  continueForm,
  defaultForm,
  describeFilters,
  fieldKeys,
  formatPoint,
  isEmptyResult,
  normalizeField,
  placeServerError,
  requestJson,
  stripFieldPrefix,
  toResultView,
  withTable,
  type RowsForm,
  type SearchLogsForm,
  type ToolForm,
} from '@/app/tools-ui/workbench-model';
import { TABLES, TABLE_NAMES } from '@/data/schema';
import { getStore } from '@/data/load';
import { executeTool, makeToolContext } from '@/tools/registry';

/** The workbench turns a form into the request an agent would send. These tests check the messages, the mapping, and that every shipped example is a real, non-empty query. */

const ctx = makeToolContext(getStore(), 'public');
const rows = (patch: Partial<RowsForm> = {}): RowsForm => ({ ...(defaultForm('query_rows') as RowsForm), ...patch });
const logs = (patch: Partial<SearchLogsForm> = {}): SearchLogsForm => ({ ...(defaultForm('search_logs') as SearchLogsForm), ...patch });

function errorsOf(form: ToolForm): Record<string, string> {
  const r = buildRequest(form);
  if (r.ok) throw new Error('expected errors');
  return r.errors;
}
function requestOf(form: ToolForm): Record<string, unknown> {
  const r = buildRequest(form);
  if (!r.ok) throw new Error(`expected a request: ${JSON.stringify(r.errors)}`);
  return r.request;
}

describe('the shipped examples are real queries', () => {
  for (const tool of TOOL_NAMES) {
    if (tool === 'get_log_context') continue;
    it(`the ${tool} example builds and returns something`, () => {
      const out = executeTool(tool, requestOf(defaultForm(tool)), ctx);
      expect(out.isError, out.text).toBe(false);
      expect(isEmptyResult(toResultView(out.body as unknown as Record<string, unknown>))).toBe(false);
    });
  }

  it('the log context form is empty until an id is given, then works on a real log id', () => {
    const empty = defaultForm('get_log_context');
    expect(errorsOf(empty).id).toMatch(/LOG-/);
    const first = executeTool('search_logs', requestOf(defaultForm('search_logs')), ctx);
    const id = toResultView(first.body as unknown as Record<string, unknown>).items[0]!.id;
    const out = executeTool('get_log_context', requestOf({ ...(empty as ToolForm & { tool: 'get_log_context' }), id }), ctx);
    expect(out.isError, out.text).toBe(false);
  });

  it('every tab has a tool and a form', () => {
    expect(TAB_IDS).toEqual(['rows', 'logs', 'metrics', 'changes', 'docs']);
    for (const t of TOOL_NAMES) expect(defaultForm(t).tool).toBe(t);
  });
});

describe('form to request: query_rows', () => {
  it('sends only what was filled in', () => {
    expect(requestOf(rows())).toEqual({
      table: 'zone_audit',
      columns: columnsFor('zone_audit'),
      where: [{ column: 'zone_id', op: '=', value: 'Z3' }],
      order_by: { column: 'ts', dir: 'asc' },
      limit: 10,
    });
  });

  it('never offers a denied column, for any table', () => {
    for (const t of TABLE_NAMES) {
      const offered = columnsFor(t);
      for (const denied of TABLES[t].denied) expect(offered).not.toContain(denied);
      expect(offered.length).toBeGreaterThan(0);
    }
    expect(columnsFor('drivers')).toEqual(['driver_id', 'depot_id', 'zone_id']);
  });

  it('changing the table drops columns, filters and ordering that do not exist there', () => {
    const next = withTable(rows(), 'skus');
    expect(next.table).toBe('skus');
    for (const c of next.columns) expect(columnsFor('skus')).toContain(c);
    expect(next.where).toEqual([]);
    expect(next.orderColumn).toBe('');
    expect(next.offset).toBe('0');
  });

  it('asks for a column when none is chosen, and for a whole number in limit and offset', () => {
    expect(errorsOf(rows({ columns: [] })).columns).toBe('choose at least one column');
    expect(errorsOf(rows({ limit: 'ten' })).limit).toBe('must be a whole number');
    expect(errorsOf(rows({ offset: '1.5' })).offset).toBe('must be a whole number');
  });

  it('shows the schema message for a number out of range, under the right field', () => {
    expect(errorsOf(rows({ limit: '99' })).limit).toMatch(/15/);
    expect(errorsOf(rows({ offset: '501' })).offset).toMatch(/500/);
    expect(errorsOf(rows({ limit: '0' })).limit).toBeDefined();
  });

  it('turns a numeric string into a number for a numeric column only', () => {
    const slots = rows({ table: 'slots', columns: ['capacity'], where: [{ column: 'capacity', op: '>=', value: '40' }], orderColumn: '' });
    expect(requestOf(slots).where).toEqual([{ column: 'capacity', op: '>=', value: 40 }]);
    const zones = rows({ table: 'zones', columns: ['name'], where: [{ column: 'name', op: '=', value: '40' }], orderColumn: '' });
    expect(requestOf(zones).where).toEqual([{ column: 'name', op: '=', value: '40' }]);
  });

  it('leaves out blank filter rows and the value of is_null', () => {
    const f = rows({
      where: [
        { column: '', op: '=', value: '' },
        { column: 'zone_id', op: 'is_null', value: 'ignored' },
      ],
    });
    expect(requestOf(f).where).toEqual([{ column: 'zone_id', op: 'is_null' }]);
  });

  it('puts filter errors on the form row, even when a blank row sits above it', () => {
    const missing = rows({
      where: [
        { column: '', op: '=', value: '' },
        { column: 'zone_id', op: '=', value: '' },
      ],
    });
    expect(errorsOf(missing)['where[1].value']).toMatch(/needs a value/);
    expect(errorsOf(rows({ where: [{ column: '', op: '=', value: 'Z3' }] }))['where[0].column']).toBe('choose a column');
    // The schema rejects the 201-character value at request index 0; the message must land on form row 1.
    const long = rows({
      where: [
        { column: '', op: '=', value: '' },
        { column: 'zone_id', op: '=', value: 'x'.repeat(201) },
      ],
    });
    expect(errorsOf(long)['where[1].value']).toBeDefined();
    expect(errorsOf(long)['where[0].value']).toBeUndefined();
  });

  it('count and group modes drop order, limit and offset and need a column to group by', () => {
    const count = requestOf(rows({ mode: 'count' }));
    expect(count).toMatchObject({ count_only: true });
    expect(count).not.toHaveProperty('order_by');
    expect(count).not.toHaveProperty('limit');
    expect(errorsOf(rows({ mode: 'group', groupColumn: '' })).group_count_by).toMatch(/column/);
    expect(requestOf(rows({ mode: 'group', groupColumn: 'actor' }))).toMatchObject({ group_count_by: 'actor' });
    const out = executeTool('query_rows', requestOf(rows({ mode: 'group', groupColumn: 'actor', where: [] })), ctx);
    expect(out.isError, out.text).toBe(false);
    expect(toResultView(out.body as unknown as Record<string, unknown>).groups?.length).toBeGreaterThan(0);
  });
});

describe('a denied column is refused by the server and the message lands at the field', () => {
  it('drivers.contact_ref in a filter: the form lets it through, the server says why', () => {
    const f = rows({ table: 'drivers', columns: ['driver_id'], where: [{ column: 'contact_ref', op: 'like', value: 'REF%' }], orderColumn: '' });
    const request = requestOf(f);
    const out = executeTool('query_rows', request, ctx);
    expect(out.isError).toBe(true);
    const error = (out.body as { error: { code: string; message: string; field?: string } }).error;
    expect(error.code).toBe('policy_denied');
    expect(error.message).toBe('Policy: column drivers.contact_ref is not queryable');
    expect(error.field).toBe('where[0].column');
    expect(placeServerError(f, error)).toEqual({ field: 'where[0].column', message: 'Policy: column drivers.contact_ref is not queryable' });
  });

  it('a message about a field the form has no control for is shown above the form', () => {
    expect(placeServerError(rows(), { message: 'Operator x needs a value', field: 'count_only' })).toEqual({ field: null, message: 'Operator x needs a value' });
    expect(placeServerError(rows(), { message: 'broken' })).toEqual({ field: null, message: 'broken' });
  });

  it('columns[2] belongs to the checkbox list, and the field prefix is trimmed under the field', () => {
    expect(normalizeField('columns[2]')).toBe('columns');
    expect(normalizeField('where[0].column')).toBe('where[0].column');
    expect(placeServerError(rows(), { message: 'x', field: 'columns[2]' }).field).toBe('columns');
    expect(stripFieldPrefix('where[0].value: Operator = needs a value', 'where[0].value')).toBe('Operator = needs a value');
    expect(stripFieldPrefix('Policy: column drivers.contact_ref is not queryable', 'where[0].column')).toBe('Policy: column drivers.contact_ref is not queryable');
  });

  it('every field key a form renders is unique', () => {
    for (const t of TOOL_NAMES) {
      const keys = fieldKeys(defaultForm(t));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe('form to request: logs, metrics, changes, docs', () => {
  it('rejects a log window over 6 hours with the limit in the message', () => {
    const e = errorsOf(logs({ from: '2026-03-14T00:00:00Z', to: '2026-03-14T06:00:01Z' }));
    expect(e.to).toMatch(/6 hours/);
    expect(e.to).toContain('2026-03-14T06:00:00Z');
    expect(buildRequest(logs({ from: '2026-03-14T00:00:00Z', to: '2026-03-14T06:00:00Z' })).ok).toBe(true);
  });

  it('rejects a window that ends before it starts, and times that are not on the calendar', () => {
    expect(errorsOf(logs({ from: '2026-03-14T07:00:00Z', to: '2026-03-14T06:00:00Z' })).to).toBe('to must be after from');
    expect(errorsOf(logs({ from: '2026-02-30T00:00:00Z' })).from).toMatch(/calendar/);
    expect(errorsOf(logs({ from: '14 March' })).from).toMatch(/timestamp must look like/);
  });

  it('checks contains and limit with the schema messages', () => {
    expect(errorsOf(logs({ contains: 'a' })).contains).toBeDefined();
    expect(errorsOf(logs({ limit: '21' })).limit).toBeDefined();
    expect(requestOf(logs({ contains: '  ', service: '' }))).not.toHaveProperty('contains');
    expect(requestOf(logs({ service: '' }))).not.toHaveProperty('service');
  });

  it('list_changes allows 48 hours and no more', () => {
    const base = defaultForm('list_changes') as Extract<ToolForm, { tool: 'list_changes' }>;
    expect(buildRequest({ ...base, from: '2026-03-12T00:00:00Z', to: '2026-03-14T00:00:00Z' }).ok).toBe(true);
    expect(errorsOf({ ...base, from: '2026-03-12T00:00:00Z', to: '2026-03-14T00:00:01Z' }).to).toMatch(/48 hours/);
  });

  it('get_metric and search_docs send what the schema wants', () => {
    expect(requestOf(defaultForm('get_metric'))).toEqual({ series: 'slots_offered_z3', from: '2026-03-14T06:00:00Z', to: '2026-03-14T08:50:00Z', step: '15m' });
    const docs = defaultForm('search_docs') as Extract<ToolForm, { tool: 'search_docs' }>;
    expect(errorsOf({ ...docs, query: 'x' }).query).toBeDefined();
    expect(requestOf({ ...docs, kind: 'runbook' })).toMatchObject({ kind: 'runbook' });
  });

  it('the server window message for a metric that has too many buckets comes back at the field', () => {
    const f = { ...(defaultForm('get_metric') as Extract<ToolForm, { tool: 'get_metric' }>), step: '5m' as const, to: '2026-03-14T12:00:00Z' };
    const out = executeTool('get_metric', requestOf(f), ctx);
    expect(out.isError).toBe(true);
    const error = (out.body as { error: { message: string; field?: string } }).error;
    expect(placeServerError(f, error).field).toBe(error.field);
    expect(placeServerError(f, error).field).not.toBeNull();
  });

  it('the request block shows an MCP tools/call payload', () => {
    const json = JSON.parse(requestJson('search_docs', { query: 'capacity profile' }));
    expect(json).toEqual({ name: 'search_docs', arguments: { query: 'capacity profile' } });
  });
});

describe('continue after a truncated result', () => {
  const view = (nextFrom: string | undefined, truncated = true) => ({ items: [], truncated, ...(nextFrom ? { nextFrom } : {}), untrusted: false });

  it('rows continue with offset = next_from', () => {
    const next = continueForm(rows(), view('10')) as RowsForm;
    expect(next.offset).toBe('10');
    expect(requestOf(next)).toMatchObject({ offset: 10 });
  });
  it('log search ascending continues with from, descending with to', () => {
    expect((continueForm(logs(), view('2026-03-14T06:10:00Z')) as SearchLogsForm).from).toBe('2026-03-14T06:10:00Z');
    const desc = continueForm(logs({ order: 'desc' }), view('2026-03-14T06:10:00Z')) as SearchLogsForm;
    expect(desc.to).toBe('2026-03-14T06:10:00Z');
    expect(desc.from).toBe('2026-03-14T06:00:00Z');
  });
  it('changes continue with from, log context with the id and no lines before', () => {
    const changes = continueForm(defaultForm('list_changes'), view('2026-03-14T03:00:00Z'));
    expect(changes).toMatchObject({ tool: 'list_changes', from: '2026-03-14T03:00:00Z' });
    const ctxForm = continueForm({ ...(defaultForm('get_log_context') as Extract<ToolForm, { tool: 'get_log_context' }>), id: 'LOG-000001' }, view('LOG-000009'));
    expect(ctxForm).toMatchObject({ id: 'LOG-000009', before: '0' });
  });
  it('gives no control when there is no cursor, the result is whole, or the tool has none', () => {
    expect(continueForm(rows(), view(undefined))).toBeNull();
    expect(continueForm(rows(), view('10', false))).toBeNull();
    expect(continueForm(rows({ mode: 'count' }), view('10'))).toBeNull();
    expect(continueForm(rows(), view('not a number'))).toBeNull();
    expect(continueForm(defaultForm('get_metric'), view('x'))).toBeNull();
    expect(continueForm(defaultForm('search_docs'), view('x'))).toBeNull();
  });

  it('a real truncated log search can be continued until it is whole, without repeats', () => {
    let form = logs({ service: '', level_min: 'DEBUG', contains: '', from: '2026-03-14T06:00:00Z', to: '2026-03-14T06:20:00Z', limit: '20' });
    form = { ...form, to: '2026-03-14T12:00:00Z' };
    const seen: string[] = [];
    for (let page = 0; page < 3; page++) {
      const out = executeTool('search_logs', requestOf(form), ctx);
      expect(out.isError, out.text).toBe(false);
      const v = toResultView(out.body as unknown as Record<string, unknown>);
      for (const item of v.items) {
        expect(seen).not.toContain(item.id);
        seen.push(item.id);
      }
      const next = continueForm(form, v);
      if (!next) break;
      form = next as SearchLogsForm;
    }
    expect(seen.length).toBeGreaterThan(20);
  });
});

describe('reading results', () => {
  it('reads rows, items, citable, count and groups, with kinds from the id', () => {
    const r = toResultView(executeTool('query_rows', requestOf(rows()), ctx).body as unknown as Record<string, unknown>);
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((i) => i.kind === 'row')).toBe(true);
    expect(r.note).toMatch(/CURRENT state/);

    const m = toResultView(executeTool('get_metric', requestOf(defaultForm('get_metric')), ctx).body as unknown as Record<string, unknown>);
    expect(m.items.every((i) => i.kind === 'metric')).toBe(true);
    expect(m.points?.length).toBe(12);
    expect(m.stats).toBeDefined();
    expect(m.ym).toBe('2026-03');
    expect(formatPoint(m.points![0]!, m.ym!)).toEqual({ time: '2026-03-14 06:10', value: expect.any(String) });
    expect(formatPoint(['14T0600', null], '2026-03').value).toBe('no data');

    const c = toResultView(executeTool('query_rows', requestOf(rows({ mode: 'count' })), ctx).body as unknown as Record<string, unknown>);
    expect(c.count).toBeGreaterThan(0);
    expect(isEmptyResult(c)).toBe(false);
  });

  it('marks an empty result and lists the filters that produced it', () => {
    const f = rows({ where: [{ column: 'zone_id', op: '=', value: 'Z9' }] });
    const request = requestOf(f);
    const v = toResultView(executeTool('query_rows', request, ctx).body as unknown as Record<string, unknown>);
    expect(isEmptyResult(v)).toBe(true);
    expect(describeFilters(request)).toEqual(['table = zone_audit', 'zone_id = Z9', 'order by ts asc']);
  });

  it('flags items the injection scan flagged', () => {
    const v = toResultView({ items: [{ id: 'LOG-000001', text: 'x', scan: ['possible_injection'] }, { id: 'LOG-000002', text: 'y' }], truncated: false, untrusted: true });
    expect(v.items.map((i) => i.flagged)).toEqual([true, false]);
    expect(v.untrusted).toBe(true);
  });
});

describe('API outcomes', () => {
  it('a 200 is ok', () => {
    expect(classifyResponse(200, null, { items: [] })).toEqual({ kind: 'ok', body: { items: [] } });
  });
  it('a 429 carries the retry time from the body, or the header when the body has none', () => {
    expect(classifyResponse(429, '30', { error: { code: 'rate_limited', message: 'm', retry_after_s: 12 } })).toEqual({ kind: 'rate_limited', retryAfterS: 12 });
    expect(classifyResponse(429, '30', { error: { code: 'rate_limited', message: 'm' } })).toEqual({ kind: 'rate_limited', retryAfterS: 30 });
    expect(classifyResponse(429, null, undefined)).toEqual({ kind: 'rate_limited', retryAfterS: 60 });
  });
  it('a tool error keeps its code, message and field', () => {
    expect(classifyResponse(400, null, { error: { code: 'policy_denied', message: 'Policy: x', field: 'columns[0]' } })).toEqual({
      kind: 'error',
      status: 400,
      code: 'policy_denied',
      message: 'Policy: x',
      field: 'columns[0]',
    });
    expect(classifyResponse(404, null, { error: { code: 'not_found', message: 'No such tool' } })).toMatchObject({ kind: 'error', status: 404 });
    expect(classifyResponse(503, null, { error: { code: 'not_found', message: 'recording unavailable' } })).toMatchObject({ status: 503, message: 'recording unavailable' });
  });
  it('a body that is not JSON is a generic error, never a thrown exception', () => {
    expect(classifyResponse(500, null, undefined)).toEqual({ kind: 'error', status: 500, code: 'internal', message: 'Request failed' });
    expect(classifyResponse(200, null, undefined)).toMatchObject({ kind: 'error' });
  });
  it('says when to retry', () => {
    expect(retryText(1)).toBe('Try again in 1 second.');
    expect(retryText(12.4)).toBe('Try again in 12 seconds.');
    expect(retryText(300)).toBe('Try again in 5 minutes.');
  });
});
