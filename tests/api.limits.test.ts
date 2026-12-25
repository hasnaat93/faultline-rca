import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLimiter, resetLimitersForTests, setClockForTests } from '@/app/api/_lib/rate-limit';
import { MAX_BODY_BYTES } from '@/app/api/_lib/http';
import { isEvidenceIdShape } from '@/app/api/_lib/validate';
import { getDataset } from '@/data/load';
import { SERIES, TABLES, TABLE_NAMES } from '@/data/schema';
import { metricId } from '@/evidence/ids';

// The replay wiring needs the pipeline and the MCP client; this file tests the routes around it.
const replayRun = vi.hoisted(() => vi.fn());
vi.mock('@/app/api/_lib/replay-wiring', () => ({ replayRun }));

const rec = vi.hoisted(() => (id: string, title: string) => ({
  meta: { run_id: id, label: `label ${id}` },
  incident: { id: `INC-${id}`, title, reporter_message: `message ${id}` },
  state: 'completed',
  ledgers: { orchestrator: [], reviewer: [] },
}));
vi.mock('@rec', () => ({ RECORDINGS: { R1: rec('R1', 'first'), R2: rec('R2', 'second') } }));

import * as healthz from '@/app/api/healthz/route';
import * as runs from '@/app/api/runs/route';
import * as replay from '@/app/api/replay/route';
import * as tool from '@/app/api/tool/[name]/route';
import * as check from '@/app/api/check/route';
import * as mcp from '@/app/api/mcp/route';

const BASE = 'http://localhost';
const CACHE = 'public, s-maxage=3600, stale-while-revalidate=86400';

// Each request gets its own address unless a test names one, so the rate limit only matters where a test is about it.
let ipSeq = 0;
const freshIp = (): Record<string, string> => ({ 'x-forwarded-for': `192.0.2.${(ipSeq++ % 250) + 1}, 10.${Math.floor(ipSeq / 250)}.0.1` });

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...freshIp(), ...headers },
  });
}
const ctx = (name: string) => ({ params: Promise.resolve({ name }) });
const callTool = (name: string, body: unknown, headers: Record<string, string> = {}) =>
  tool.POST(post(`/api/tool/${name}`, body, headers), ctx(name));
const getReplay = (qs: string, headers: Record<string, string> = {}) =>
  replay.GET(new Request(`${BASE}/api/replay${qs}`, { headers: { ...freshIp(), ...headers } }));

async function err(res: Response): Promise<{ code: string; message: string; retry_after_s?: number }> {
  const body = (await res.json()) as { error: { code: string; message: string; retry_after_s?: number } };
  return body.error;
}

/** A request whose body arrives as a stream with no Content-Length at all. */
function streamed(path: string, bytes: number, headers: Record<string, string> = {}): Request {
  const chunk = new TextEncoder().encode(' '.repeat(1024));
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= bytes) return controller.close();
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  return new Request(`${BASE}${path}`, { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
}

beforeEach(() => {
  resetLimitersForTests();
  replayRun.mockReset();
  replayRun.mockImplementation(async (run: string, opts: { drop: string[] }) => ({ runId: run, drop: opts.drop }));
});
afterEach(() => setClockForTests());

describe('every route: runtime and duration', () => {
  it.each([
    ['healthz', healthz],
    ['runs', runs],
    ['replay', replay],
    ['tool', tool],
    ['check', check],
    ['mcp', mcp],
  ])('%s runs on node with maxDuration 10', (_n, mod) => {
    expect(mod.runtime).toBe('nodejs');
    expect(mod.maxDuration).toBe(10);
  });
});

describe('healthz and runs', () => {
  it('healthz answers ok', async () => {
    const res = healthz.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('runs lists the recordings in run order', async () => {
    const res = runs.GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runs: Array<{ run_id: string; incident_id: string; title: string; label: string; state: string }> };
    expect(body.runs.map((r) => r.run_id)).toEqual(['R1', 'R2']);
    expect(body.runs[0]).toMatchObject({ incident_id: 'INC-R1', title: 'first', reporter_message: 'message R1', label: 'label R1', state: 'completed' });
  });

  it('runs is an empty list when there are no recordings', async () => {
    vi.resetModules();
    vi.doMock('@rec', () => ({ RECORDINGS: {} }));
    const fresh = await import('@/app/api/runs/route');
    const res = fresh.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ runs: [] });
    vi.doUnmock('@rec');
    vi.resetModules();
  });
});

describe('body size limit (16 KB)', () => {
  const big = (n: number) => JSON.stringify({ pad: 'x'.repeat(n) });

  it('refuses a body over the limit with 413 and an ApiError, on every POST route', async () => {
    const body = big(MAX_BODY_BYTES + 1);
    for (const res of [
      await callTool('search_logs', body),
      await check.POST(post('/api/check', body)),
      await replay.POST(post('/api/replay', body)),
    ]) {
      expect(res.status).toBe(413);
      expect((await err(res)).code).toBe('too_large');
    }
  });

  it('counts bytes as it reads when there is no Content-Length', async () => {
    const res = await callTool('search_logs', 'x');
    expect(res.status).toBe(400); // sanity: a small body is read
    const huge = streamed('/api/tool/search_logs', MAX_BODY_BYTES * 4);
    expect(huge.headers.get('content-length')).toBeNull();
    const refused = await tool.POST(huge, ctx('search_logs'));
    expect(refused.status).toBe(413);
  });

  it('is not fooled by a Content-Length that is too small', async () => {
    const lying = post('/api/replay', big(MAX_BODY_BYTES * 2), { 'content-length': '20' });
    const res = await replay.POST(lying);
    expect(res.status).toBe(413);
  });

  it('refuses a truthful oversize Content-Length without reading', async () => {
    const req = new Request(`${BASE}/api/check`, { method: 'POST', body: '{}', headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
    expect((await check.POST(req)).status).toBe(413);
  });

  it('counts bytes, not characters', async () => {
    // 6,000 three-byte characters are 18,000 bytes and 6,000 characters.
    const res = await check.POST(post('/api/check', JSON.stringify({ pad: '€'.repeat(6000) })));
    expect(res.status).toBe(413);
  });

  it('accepts a body at exactly the limit (then fails on its content, not its size)', async () => {
    const overhead = big(0).length;
    const body = big(MAX_BODY_BYTES - overhead);
    expect(new TextEncoder().encode(body).byteLength).toBe(MAX_BODY_BYTES);
    const res = await check.POST(post('/api/check', body));
    expect(res.status).toBe(400);
    expect((await err(res)).code).toBe('bad_request');
  });

  it('rejects invalid JSON and invalid UTF-8 with 400', async () => {
    expect((await replay.POST(post('/api/replay', '{not json'))).status).toBe(400);
    const bad = new Request(`${BASE}/api/replay`, { method: 'POST', body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) });
    expect((await replay.POST(bad)).status).toBe(400);
  });
});

describe('rate limit', () => {
  it('allows 30 tool calls a minute per IP, then 429 with Retry-After', async () => {
    let now = 1_000_000;
    setClockForTests(() => now);
    const ip = { 'x-forwarded-for': '203.0.113.7' };
    for (let i = 0; i < 30; i++) {
      const ok = await callTool('list_sources', {}, ip);
      expect(ok.status, `call ${i + 1}`).toBe(200);
      now += 100;
    }
    const limited = await callTool('list_sources', {}, ip);
    expect(limited.status).toBe(429);
    const retry = Number(limited.headers.get('retry-after'));
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
    const e = await err(limited);
    expect(e.code).toBe('rate_limited');
    expect(e.retry_after_s).toBe(retry);

    // Another address has its own budget.
    expect((await callTool('list_sources', {}, { 'x-forwarded-for': '203.0.113.8' })).status).toBe(200);

    // The window slides: a minute later the first IP may call again.
    now += 61_000;
    expect((await callTool('list_sources', {}, ip)).status).toBe(200);
  });

  it('uses the first hop of x-forwarded-for', async () => {
    for (let i = 0; i < 30; i++) {
      await callTool('list_sources', {}, { 'x-forwarded-for': `198.51.100.1, 10.0.0.${i}` });
    }
    expect((await callTool('list_sources', {}, { 'x-forwarded-for': '198.51.100.1, 10.9.9.9' })).status).toBe(429);
    expect((await callTool('list_sources', {}, { 'x-forwarded-for': '10.9.9.9, 198.51.100.1' })).status).toBe(200);
  });

  it('allows 6 replays with dropped ids a minute per IP, then 429; plain GET replays have their own budget', async () => {
    const ip = { 'x-forwarded-for': '203.0.113.50' };
    for (let i = 0; i < 6; i++) expect((await replay.POST(post('/api/replay', { run: 'R2' }, ip))).status).toBe(200);
    const limited = await replay.POST(post('/api/replay', { run: 'R1' }, ip));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    expect((await err(limited)).code).toBe('rate_limited');
    expect((await getReplay('?run=R1', ip)).status).toBe(200);
    expect(replayRun).toHaveBeenCalledTimes(7);
  });

  it('allows 30 plain replays a minute per IP, then 429', async () => {
    const ip = { 'x-forwarded-for': '203.0.113.51' };
    for (let i = 0; i < 30; i++) expect((await getReplay('?run=R1', ip)).status).toBe(200);
    const limited = await getReplay('?run=R1', ip);
    expect(limited.status).toBe(429);
    expect((await replay.POST(post('/api/replay', { run: 'R1' }, ip))).status).toBe(200);
  });

  it('allows 30 MCP requests a minute per IP, then 429 with Retry-After; another address is not affected', async () => {
    const ip = { 'x-forwarded-for': '203.0.113.70' };
    const ping = (headers: Record<string, string>) =>
      mcp.POST(post('/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_sources', arguments: {} } }, { accept: 'application/json, text/event-stream', ...headers }));
    for (let i = 0; i < 30; i++) expect((await ping(ip)).status, `call ${i + 1}`).toBe(200);
    const limited = await ping(ip);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect((await err(limited)).code).toBe('rate_limited');
    expect((await ping({ 'x-forwarded-for': '203.0.113.71' })).status).toBe(200);
    // Its own budget: the tool route is not used up by MCP calls.
    expect((await callTool('list_sources', {}, ip)).status).toBe(200);
  });

  it('a 429 is never cacheable', async () => {
    const ip = { 'x-forwarded-for': '203.0.113.60' };
    for (let i = 0; i < 30; i++) await getReplay('?run=R1', ip);
    const limited = await getReplay('?run=R1', ip);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('cache-control')).toBe('no-store');
  });

  it('the limiter memory is bounded and forgets old callers', () => {
    let now = 0;
    setClockForTests(() => now);
    const lim = createLimiter({ max: 2, windowMs: 1000, maxKeys: 5 });
    for (let i = 0; i < 50; i++) lim.check(`ip-${i}`);
    expect(lim.size()).toBeLessThanOrEqual(5);
    now += 5000;
    lim.check('late');
    expect(lim.size()).toBe(1); // expired keys are pruned when the map is full or on the next sweep
  });
});

describe('generic errors', () => {
  const LEAKS = [/boom/i, /secret/i, /\bat\s+\S+\s*\(/, /\.tsx?:\d+/, /node_modules/, /[A-Z]:\\/, /\/home\//, /stack/i];

  it('a failure inside the replay gives a fixed 500 with no message, stack or path', async () => {
    replayRun.mockRejectedValueOnce(new Error('boom at D:\\secret\\place\\file.ts:12:3'));
    const res = await getReplay('?run=R1');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: { code: 'internal', message: 'Internal error' } });
    for (const re of LEAKS) expect(text).not.toMatch(re);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('a failure on POST replay is generic too', async () => {
    replayRun.mockImplementationOnce(() => {
      throw new Error('boom /home/secret/x.ts');
    });
    const res = await replay.POST(post('/api/replay', { run: 'R1', drop: ['LOG-000001'] }));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe(JSON.stringify({ error: { code: 'internal', message: 'Internal error' } }));
  });

  it('validation errors do not echo what the caller sent', async () => {
    const attack = 'ZZ-<script>alert(1)</script>-../../etc/passwd';
    const responses = [
      await getReplay(`?run=${encodeURIComponent(attack)}`),
      await replay.POST(post('/api/replay', { run: attack })),
      await replay.POST(post('/api/replay', { run: 'R1', drop: [attack] })),
      await replay.POST(post('/api/replay', { run: 'R1', [attack]: 1 })),
      await callTool(attack, {}),
      await check.POST(post('/api/check', { label: attack, citations: [] })),
    ];
    for (const res of responses) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      const text = await res.text();
      expect(text).not.toContain('script');
      expect(text).not.toContain('passwd');
      for (const re of LEAKS) expect(text).not.toMatch(re);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
  });
});

describe('replay: run ids and drop ids', () => {
  it('refuses a missing, unknown or inherited run id and never calls the replay', async () => {
    const cases: Array<[string, number]> = [
      ['', 400],
      ['?run=', 400],
      ['?run=R9', 404],
      ['?run=r1', 404],
      ['?run=constructor', 404],
      ['?run=__proto__', 404],
      ['?run=toString', 404],
      ['?run=R3', 404], // in the committed list, but there is no recording
      ['?run=R1&run=R2', 400],
    ];
    for (const [qs, status] of cases) {
      const res = await getReplay(qs);
      expect(res.status, qs).toBe(status);
      expect(res.headers.get('cache-control'), qs).toBe('no-store');
    }
    expect(replayRun).not.toHaveBeenCalled();
  });

  it('rejects any other query parameter so the CDN key cannot be varied', async () => {
    const res = await getReplay('?run=R1&nocache=123');
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(replayRun).not.toHaveBeenCalled();
  });

  it('POST validates the run id the same way', async () => {
    for (const body of [{ run: 'R9' }, { run: 'constructor' }, { run: 'R3' }]) {
      expect((await replay.POST(post('/api/replay', body))).status).toBe(404);
    }
    for (const body of [{}, { run: 1 }, { run: null }, { run: ['R1'] }, [], 'R1', null]) {
      const res = await replay.POST(post('/api/replay', JSON.stringify(body)));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await replay.POST(post('/api/replay', ''))).status).toBe(400);
    expect(replayRun).not.toHaveBeenCalled();
  });

  it('allows up to 10 drop ids and passes them on; 11 is a 400', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `LOG-${String(i + 1).padStart(6, '0')}`);
    const ok = await replay.POST(post('/api/replay', { run: 'R1', drop: ids }));
    expect(ok.status).toBe(200);
    expect(replayRun).toHaveBeenCalledWith('R1', { drop: ids });

    const tooMany = await replay.POST(post('/api/replay', { run: 'R1', drop: [...ids, 'LOG-000011'] }));
    expect(tooMany.status).toBe(400);
    expect((await err(tooMany)).message).toContain('at most 10');
    expect(replayRun).toHaveBeenCalledTimes(1);
  });

  it('accepts every evidence id shape and rejects other strings', async () => {
    const good = ['LOG-000412', 'DEP-0232', 'CFG-0420', 'MET-inventory_p95_ms-20260314T0605', 'ROW-zones-Z3', 'ROW-route_runs-RR-20260314-Z3-0600', 'DOC-rb-slots-3'];
    expect((await replay.POST(post('/api/replay', { run: 'R1', drop: good }))).status).toBe(200);
    for (const bad of ['', 'LOG-12', 'log-000001', 'hello', 'LOG-000001; DROP', 'ROW-zones-Z3 ', 'DEP-0232\n', 'x'.repeat(200), 'ROW-zones-' + 'a'.repeat(80)]) {
      const res = await replay.POST(post('/api/replay', { run: 'R1', drop: [bad] }));
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    for (const body of [{ run: 'R1', drop: 'LOG-000001' }, { run: 'R1', drop: [1] }, { run: 'R1', drop: null }, { run: 'R1', extra: 1 }]) {
      expect((await replay.POST(post('/api/replay', body))).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('collapses duplicate drop ids and treats a missing drop as none', async () => {
    await replay.POST(post('/api/replay', { run: 'R1', drop: ['LOG-000001', 'LOG-000001'] }));
    expect(replayRun).toHaveBeenLastCalledWith('R1', { drop: ['LOG-000001'] });
    await replay.POST(post('/api/replay', { run: 'R2' }));
    expect(replayRun).toHaveBeenLastCalledWith('R2', { drop: [] });
  });
});

describe('cache headers', () => {
  it('a GET replay of an unmodified run is cacheable by the CDN, and only that', async () => {
    const res = await getReplay('?run=R1');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(CACHE);
    expect(replayRun).toHaveBeenCalledWith('R1', { drop: [] });
  });

  it('a POST replay is never cacheable, even with no drop ids', async () => {
    for (const body of [{ run: 'R1' }, { run: 'R1', drop: ['LOG-000001'] }]) {
      const res = await replay.POST(post('/api/replay', body));
      expect(res.status).toBe(200);
      const cc = res.headers.get('cache-control') ?? '';
      expect(cc).toBe('no-store');
      expect(cc).not.toMatch(/public|s-maxage|stale/);
    }
  });

  it('no other route sets a public cache header', async () => {
    const responses = [healthz.GET(), runs.GET(), await callTool('list_sources', {})];
    for (const res of responses) expect(res.headers.get('cache-control') ?? '').not.toMatch(/public|s-maxage/);
  });
});

describe('methods', () => {
  it('answers a method a route does not serve with 405, an ApiError and an Allow header', async () => {
    const cases: Array<[string, Response, string]> = [
      ['healthz POST', healthz.POST(), 'GET'],
      ['healthz DELETE', healthz.DELETE(), 'GET'],
      ['runs POST', runs.POST(), 'GET'],
      ['runs PUT', runs.PUT(), 'GET'],
      ['replay PUT', replay.PUT(), 'GET, POST'],
      ['replay DELETE', replay.DELETE(), 'GET, POST'],
      ['replay PATCH', replay.PATCH(), 'GET, POST'],
      ['tool GET', tool.GET(), 'POST'],
      ['tool DELETE', tool.DELETE(), 'POST'],
      ['check GET', check.GET(), 'POST'],
      ['check PUT', check.PUT(), 'POST'],
    ];
    for (const [label, res, allow] of cases) {
      expect(res.status, label).toBe(405);
      expect(res.headers.get('allow'), label).toBe(allow);
      expect((await err(res)).code, label).toBe('method_not_allowed');
    }
  });
});

describe('/api/tool/[name]', () => {
  it('runs an evidence tool as the public caller and returns its body', async () => {
    const res = await callTool('list_sources', {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { counts: { logs: number } };
    expect(body.counts.logs).toBeGreaterThan(0);
  });

  it('takes an empty body as no arguments', async () => {
    expect((await callTool('list_sources', '')).status).toBe(200);
  });

  it('answers an unknown tool name with 404', async () => {
    for (const name of ['nope', 'constructor', '__proto__', 'x'.repeat(100), 'LIST_SOURCES']) {
      const res = await callTool(name, {});
      expect(res.status, name).toBe(404);
      expect((await err(res)).code).toBe('not_found');
    }
  });

  it('denies a terminal tool with 400 and a ToolErrorBody', async () => {
    for (const name of ['submit_rca', 'submit_review']) {
      const res = await callTool(name, {});
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('policy_denied');
    }
  });

  it('gives a field-level ToolErrorBody with 400 for invalid input', async () => {
    const res = await callTool('search_logs', { from: 'yesterday', to: '2026-03-14T07:00:00Z' });
    expect(res.status).toBe(400);
    const e = ((await res.json()) as { error: { code: string; field?: string } }).error;
    expect(e.code).toBe('invalid_input');
    expect(e.field).toBe('from');

    const unknownKey = await callTool('list_sources', { sql: 'select 1' });
    expect(unknownKey.status).toBe(400);
    expect(((await unknownKey.json()) as { error: { field?: string } }).error.field).toBe('sql');
  });

  it('answers non-JSON and non-object bodies with a ToolErrorBody', async () => {
    const bad = await callTool('search_logs', '{nope');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('invalid_input');
    expect((await callTool('search_logs', '[1,2]')).status).toBe(400);
    expect((await callTool('search_logs', 'null')).status).toBe(400);
  });

  it('refuses a denied column from the public caller', async () => {
    const res = await callTool('query_rows', { table: 'drivers', columns: ['driver_id', 'contact_ref'] });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toMatch(/invalid_input|policy_denied/);
  });

  it('maps an evidence id that does not exist to 404 with the tool error body', async () => {
    const res = await callTool('get_evidence', { id: 'LOG-999999' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
  });
});

describe('replay service errors', () => {
  const replayError = (code: string) => Object.assign(new Error('internal detail D:\\secret\\x.ts'), { name: 'ReplayError', code });

  it.each([
    ['unknown_run', 404, 'not_found'],
    ['too_many_drops', 400, 'bad_request'],
    ['bad_drop_id', 400, 'bad_request'],
    ['unknown_incident', 500, 'internal'],
    ['something_new', 500, 'internal'],
  ])('maps %s to %i without the service message', async (code, status, apiCode) => {
    replayRun.mockRejectedValueOnce(replayError(code));
    const res = await getReplay('?run=R1');
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe(apiCode);
    expect(text).not.toMatch(/secret|detail/);
  });

  it('an ordinary Error that happens to carry a code is still a generic 500', async () => {
    replayRun.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unknown_run' }));
    expect((await replay.POST(post('/api/replay', { run: 'R1' }))).status).toBe(500);
  });
});

describe('replay wiring (the real module, with the replay service captured)', () => {
  it('hands the service the recordings, incidents, a store factory, an MCP client factory and the scan', async () => {
    vi.resetModules();
    const spy = vi.fn(async (_deps: unknown, runId: string) => ({ runId }));
    vi.doMock('@/agent/replay-service', () => ({ replayRunWith: spy }));
    vi.doMock('@rec', () => ({ RECORDINGS: { R1: rec('R1', 'first'), R2: rec('R2', 'second') } }));
    const wiring = await vi.importActual<typeof import('@/app/api/_lib/replay-wiring')>('@/app/api/_lib/replay-wiring');
    const { getStore } = await import('@/data/load');
    const { getTaint } = await import('@/tools/injection-scan');

    await wiring.replayRun('R1', { drop: ['LOG-000001'] });
    expect(spy).toHaveBeenCalledTimes(1);
    const [deps, runId, opts] = spy.mock.calls[0] as unknown as [import('@/agent/replay-service').ReplayDeps, string, { drop: string[] }];
    expect(runId).toBe('R1');
    expect(opts).toEqual({ drop: ['LOG-000001'] });

    // Recordings and incidents are the bundled ones.
    expect(Object.keys(deps.recordings)).toEqual(['R1', 'R2']);
    expect(deps.incidents.map((i) => i.id)).toEqual(expect.arrayContaining(['INC-1042', 'INC-1049', 'INC-1057']));

    // No drop: the shared store itself, so the replay sees what the recording saw.
    const shared = getStore();
    expect(deps.createStore(new Set())).toBe(shared);
    expect(shared.info().datasetHash).not.toBeNull();

    // Drop: a separate store without the id, same dataset hash, the shared store untouched.
    const planted = 'LOG-008741';
    expect(shared.getEvidence(planted)).not.toBeNull();
    expect(getTaint(shared).has(planted)).toBe(true);
    const dropped = deps.createStore(new Set([planted, 'DEP-0232']));
    expect(dropped).not.toBe(shared);
    expect(dropped.getEvidence(planted)).toBeNull();
    expect(dropped.getEvidence('DEP-0232')).toBeNull();
    expect(dropped.info().datasetHash).toBe(shared.info().datasetHash);
    expect(shared.getEvidence(planted)).not.toBeNull();
    expect(deps.taint(dropped).has(planted)).toBe(false);
    expect(deps.taint(shared)).toBe(getTaint(shared));

    // The MCP client factory gives a working in-process client with the nine evidence tools.
    const client = await deps.connect(shared);
    try {
      expect((await client.listTools()).map((t) => t.name).sort()).toEqual(
        ['check_claim', 'get_evidence', 'get_log_context', 'get_metric', 'list_changes', 'list_sources', 'query_rows', 'search_docs', 'search_logs'],
      );
      const out = await client.callTool('get_evidence', { id: 'DEP-0232' });
      expect(out.isError).toBe(false);
    } finally {
      await client.close();
    }
    vi.doUnmock('@/agent/replay-service');
    vi.doUnmock('@rec');
    vi.resetModules();
  });
});

describe('drop id shape', () => {
  it('accepts the id of every real evidence item, so any of them can be dropped', () => {
    const ds = getDataset();
    const ids: string[] = [
      ...ds.logs.map((l) => l.id),
      ...ds.deploys.map((d) => d.id),
      ...ds.configChanges.map((c) => c.id),
      ...ds.docs.map((d) => d.id),
    ];
    for (const t of TABLE_NAMES) for (const row of ds.tables[t]) ids.push(`ROW-${t}-${String(row[TABLES[t].pk])}`);
    for (const s of SERIES) for (const stamp of ['20260309T0000', '20260314T0605', '20260318T2355']) ids.push(metricId(s, stamp));
    expect(ids.length).toBeGreaterThan(1000);
    const rejected = ids.filter((id) => !isEvidenceIdShape(id));
    expect(rejected.slice(0, 5)).toEqual([]);
  });
});
