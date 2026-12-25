/**
 * Browser smoke test (docs/acceptance.md, AC16 to AC18).
 *
 *   npm run build && npm run smoke              starts `next start` on a free port, runs everything, stops it
 *   npm run smoke -- --url https://host         post-deploy: no server is started; loads /, replays R1, lists the MCP tools, loads /check
 *   npm run smoke -- --shots <folder>           also save screenshots (360 and 1280 px) of each screen into the folder
 *
 * Chrome through playwright-core (channel 'chrome', headless). The server is a child process spawned
 * without a shell; it is stopped by its own pid in a `finally` block and the script then asserts that
 * the port is closed. Every browser context sends its own `x-forwarded-for`, so the per-IP replay limit
 * (6 a minute, best effort) is not used up by the flows below; the limit itself is checked once on
 * purpose. Against a deployed URL the platform sets that header, so the per-flow addresses are ignored
 * there and the rate limit may trip: run the post-deploy smoke at most once a minute (it makes three replay requests). Exit code 0 only
 * when every check passes.
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { isMain } from './readme-numbers';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWPORTS = [
  { width: 360, height: 740 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
] as const;

let shotsDir: string | undefined;
async function shot(page: Page, name: string, fullPage = true): Promise<void> {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}.png`), fullPage });
}

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes += 1;
  else failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n      ${detail.slice(0, 500)}` : ''}`);
}

// ---------------------------------------------------------------------------------------------
// Server

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(250);
  }
  return false;
}

function stopServer(child: ChildProcess): void {
  if (child.pid === undefined) return;
  // By its own pid only. On Windows /T also ends the node child that `next start` may fork.
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
}

// ---------------------------------------------------------------------------------------------
// Helpers

let ipCounter = 10;
const nextIp = (): string => `10.77.0.${(ipCounter += 1)}`;

interface Session {
  context: BrowserContext;
  page: Page;
  errors: string[];
  dialogs: string[];
}

async function session(browser: Browser, vp: { width: number; height: number }, opts: { reducedMotion?: 'reduce' | 'no-preference' } = {}): Promise<Session> {
  const context = await browser.newContext({ viewport: vp, reducedMotion: opts.reducedMotion ?? 'no-preference', extraHTTPHeaders: { 'x-forwarded-for': nextIp() } });
  // tsx compiles with keepNames: functions passed to page.evaluate then call a `__name` helper that the page does not have.
  await context.addInitScript('globalThis.__name = (fn) => fn;');
  const page = await context.newPage();
  const errors: string[] = [];
  const dialogs: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  return { context, page, errors, dialogs };
}

const hscroll = (page: Page) => page.evaluate(() => ({ doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, body: document.body.scrollWidth - document.body.clientWidth }));

interface Focus {
  tag: string;
  cls: string;
  claim: string | null;
  outlineWidth: string;
  outlineStyle: string;
  inAside: boolean;
  inDialog: boolean;
}
const focused = (page: Page): Promise<Focus | null> =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return null;
    const cs = getComputedStyle(a);
    return { tag: a.tagName, cls: a.className?.toString?.() ?? '', claim: a.dataset?.claimId ?? null, outlineWidth: cs.outlineWidth, outlineStyle: cs.outlineStyle, inAside: !!a.closest('aside'), inDialog: !!a.closest('dialog') };
  });

async function tabTo(page: Page, pred: (f: Focus) => boolean, max = 90): Promise<Focus | null> {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const f = await focused(page);
    if (f && pred(f)) return f;
  }
  return null;
}

let axeSource: string | null = null;
async function axe(page: Page, label: string): Promise<void> {
  axeSource ??= readFileSync(join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
  await page.evaluate(axeSource);
  const bad = await page.evaluate(async () => {
    const res = await (window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: Array<{ id: string; impact: string | null; nodes: Array<{ target: unknown[] }> }> }> } }).axe.run(document, { resultTypes: ['violations'] });
    return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`);
  });
  check(`axe: no serious or critical violations (${label})`, bad.length === 0, bad.join('; '));
}

async function metaTags(page: Page, label: string): Promise<void> {
  const m = await page.evaluate(() => {
    const get = (sel: string) => document.querySelector(sel)?.getAttribute('content') ?? '';
    return { title: document.title, description: get('meta[name="description"]'), ogTitle: get('meta[property="og:title"]'), ogDescription: get('meta[property="og:description"]'), ogImage: get('meta[property="og:image"]'), icon: !!document.querySelector('link[rel~="icon"]') };
  });
  check(`title, description, og:title, og:description, og:image and icon are set (${label})`, !!(m.title && m.description && m.ogTitle && m.ogDescription && m.ogImage && m.icon), JSON.stringify(m));
}

// ---------------------------------------------------------------------------------------------
// API checks (no browser)

/** A real MCP client over real HTTP: the nine read-only tools, one call, and a refusal of a bad argument. */
async function mcpClientChecks(base: string, xff: string | null): Promise<void> {
  const client = new Client({ name: 'faultline-smoke', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: xff ? { 'x-forwarded-for': xff } : {} } }));
    const { tools } = await client.listTools();
    check('an MCP client lists the nine tools, all read-only', tools.length === 9 && tools.every((t) => t.annotations?.readOnlyHint === true), `${tools.length}: ${tools.map((t) => t.name).join(',')}`);
    const sources = await client.callTool({ name: 'list_sources', arguments: {} });
    check('an MCP client calls list_sources and gets data', sources.isError !== true && JSON.stringify(sources.content).length > 40, JSON.stringify(sources).slice(0, 200));
    const bad = await client.callTool({ name: 'search_logs', arguments: { nope: 1 } });
    check('an MCP tool call with an unknown argument is refused with isError, not run', bad.isError === true, JSON.stringify(bad).slice(0, 200));
  } catch (e) {
    check('an MCP client over HTTP works', false, e instanceof Error ? e.message : String(e));
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function apiChecks(base: string): Promise<void> {
  const headers = (xff: string) => ({ 'x-forwarded-for': xff });

  const runs = await fetch(`${base}/api/runs`, { headers: headers(nextIp()) });
  const runsBody = (await runs.json()) as { runs: Array<{ run_id: string; reporter_message: string }> };
  check('GET /api/runs lists R1 to R5', runs.status === 200 && runsBody.runs.map((r) => r.run_id).join(',') === 'R1,R2,R3,R4,R5', JSON.stringify(runsBody.runs.map((r) => r.run_id)));
  check('every run carries its reporter message', runsBody.runs.every((r) => typeof r.reporter_message === 'string' && r.reporter_message.length > 20));
  for (const h of ['x-frame-options', 'x-content-type-options', 'referrer-policy', 'content-security-policy']) check(`header ${h} is present`, runs.headers.has(h), [...runs.headers.keys()].join(','));
  check('frame-ancestors none and X-Frame-Options DENY', /frame-ancestors 'none'/.test(runs.headers.get('content-security-policy') ?? '') && runs.headers.get('x-frame-options') === 'DENY');

  const ip = nextIp();
  const t0 = Date.now();
  const replay = await fetch(`${base}/api/replay?run=R1`, { headers: headers(ip) });
  const ms = Date.now() - t0;
  const result = (await replay.json()) as { diverged: unknown; state: string; final: { claims: unknown[] } | null };
  check('GET /api/replay?run=R1 answers 200 with no divergence and the recorded state', replay.status === 200 && result.diverged === null && result.state === 'completed' && (result.final?.claims.length ?? 0) > 0, `${replay.status} ${JSON.stringify(result.diverged)}`);
  check('the no-drop replay carries Cache-Control with s-maxage', /s-maxage=\d+/.test(replay.headers.get('cache-control') ?? ''), String(replay.headers.get('cache-control')));
  check('the replay answered within the route maxDuration of 10 s', ms < 10_000, `${ms} ms`);

  const drop = await fetch(`${base}/api/replay`, { method: 'POST', headers: { ...headers(ip), 'content-type': 'application/json' }, body: JSON.stringify({ run: 'R1', drop: ['DEP-0232'] }) });
  const dropped = (await drop.json()) as { diverged: { seq: number } | null; final: { claims: Array<{ id: string; citations: Array<{ evidence_id: string; status: string }> }> } | null };
  const lost = (dropped.final?.claims ?? []).flatMap((c) => c.citations).filter((c) => c.evidence_id === 'DEP-0232');
  check(
    'POST /api/replay with a dropped cited id reports the divergence, continues, and no citation of that id counts',
    drop.status === 200 && dropped.diverged !== null && dropped.final !== null && lost.length > 0 && lost.every((c) => c.status === 'unknown_id'),
    JSON.stringify({ diverged: dropped.diverged, lost }),
  );

  const missing = await fetch(`${base}/api/replay?run=R9`, { headers: headers(nextIp()) });
  check('an unknown run is a generic 404 with no stack or path', missing.status === 404 && !/ at |\\|node_modules/.test(await missing.text()));

  // The rate limit, once, from an address of its own.
  const rl = nextIp();
  const codes: number[] = [];
  for (let i = 0; i < 32; i += 1) codes.push((await fetch(`${base}/api/replay?run=R5`, { headers: headers(rl) })).status);
  check('the 31st plain replay in a minute from one address is a 429', codes.slice(0, 30).every((c) => c === 200) && codes[30] === 429, codes.join(','));

  const mcpHeaders = { ...headers(nextIp()), 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const list = await fetch(`${base}/api/mcp`, { method: 'POST', headers: mcpHeaders, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  const listBody = (await list.json()) as { result?: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> } };
  const tools = listBody.result?.tools ?? [];
  check('POST /api/mcp tools/list answers with read-only tools', list.status === 200 && tools.length >= 8 && tools.every((t) => t.annotations?.readOnlyHint === true), `${list.status} ${tools.map((t) => t.name).join(',')}`);
  check('no submit or action tool is listed to the public', !tools.some((t) => /submit|restart|write|delete|update/.test(t.name)), tools.map((t) => t.name).join(','));
  const get = await fetch(`${base}/api/mcp`, { headers: headers(nextIp()) });
  check('GET /api/mcp is 405', get.status === 405, String(get.status));
  await mcpClientChecks(base, nextIp());

  const tool = await fetch(`${base}/api/tool/query_rows`, { method: 'POST', headers: { ...headers(nextIp()), 'content-type': 'application/json' }, body: JSON.stringify({ table: 'drivers', columns: ['contact_ref'] }) });
  check('a denied column is refused by policy (400), not returned', tool.status === 400 && /not queryable/.test(await tool.text()), String(tool.status));
}

// ---------------------------------------------------------------------------------------------
// Browser checks

async function investigation(browser: Browser, base: string): Promise<void> {
  for (const vp of VIEWPORTS) {
    const tag = `/ @${vp.width}`;
    const s = await session(browser, vp);
    const { page } = s;
    await page.goto(`${base}/`);
    await page.waitForSelector('.claims');
    await metaTags(page, tag);
    const hs = await hscroll(page);
    check(`no horizontal scroll (${tag})`, hs.doc <= 0 && hs.body <= 0, JSON.stringify(hs));
    if (vp.width !== 768) {
      await shot(page, `investigation-r1-${vp.width}-fold`, false);
      await shot(page, `investigation-r1-${vp.width}-full`);
    }
    const strip = await page.locator('.strip').boundingBox();
    // The one-sentence intro comes first, so on a phone the strip may start in the first screen and a quarter; on wider screens it is above the fold.
    const stripLimit = vp.width < 640 ? vp.height * 1.25 : vp.height - 80;
    check(`the draft versus final strip starts near the top (${tag})`, strip !== null && strip.y < stripLimit, JSON.stringify(strip));
    check(`the reporter message of the run is shown (${tag})`, (await page.locator('#main').innerText()).includes('no delivery slots available'));

    const found = await tabTo(page, (f) => f.tag === 'BUTTON' && f.cls.includes('sentence'));
    check(`Tab reaches a sentence (${tag})`, found !== null);
    if (found) {
      check(`focus is visible: a 3 px solid outline (${tag})`, found.outlineWidth === '3px' && found.outlineStyle === 'solid', JSON.stringify(found));
      await page.keyboard.press('Enter');
      if (vp.width >= 640) {
        await page.waitForFunction(() => !!document.activeElement?.closest('aside'));
        check(`Enter moves focus into the evidence panel (${tag})`, (await focused(page))?.inAside === true);
        check(`the quote is highlighted in the panel (${tag})`, (await page.locator('aside mark').count()) >= 1);
        await page.keyboard.press('Escape');
        check(`Escape returns focus to the sentence (${tag})`, (await focused(page))?.claim === found.claim);
      } else {
        await page.waitForSelector('dialog[open]');
        check(`the evidence dialog takes focus (${tag})`, (await focused(page))?.inDialog === true);
        for (let i = 0; i < 25; i += 1) await page.keyboard.press('Tab');
        check(`focus stays inside the dialog (${tag})`, (await focused(page))?.inDialog === true);
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog:not([open])', { state: 'attached' });
        check(`Escape closes it and focus returns to the sentence (${tag})`, (await focused(page))?.claim === found.claim);
      }
    }

    await page.getByRole('tab', { name: 'Reviewer' }).click();
    await page.getByRole('tab', { name: 'Steps' }).click();
    check(`the steps tab lists the steps (${tag})`, (await page.locator('.step').count()) >= 6);
    const hs2 = await hscroll(page);
    check(`no horizontal scroll on the steps tab (${tag})`, hs2.doc <= 0, JSON.stringify(hs2));
    await page.getByRole('tab', { name: 'RCA' }).click();

    // The Replay button asks the server again and says what came back.
    const replayResponse = page.waitForResponse((r) => r.url().includes('/api/replay') && r.request().method() === 'GET');
    await page.getByRole('button', { name: 'Replay', exact: true }).click();
    check(`the Replay button re-asks the server (${tag})`, (await replayResponse).status() === 200);
    await page.getByText('with no divergence from the recording').waitFor();
    check(`the Replay button reports no divergence (${tag})`, !(await page.locator('#main').innerText()).includes('Diverged at step'));

    // The first screen says what the tool is for, in words a visitor can read, and the footer lines up with the page.
    check(`the first screen says what Faultline does and for whom (${tag})`, /on-call engineer/.test(await page.locator('.intro').innerText()));
    const lefts = await page.evaluate(() => ({ main: document.querySelector('#main .intro')!.getBoundingClientRect().left, footer: document.querySelector('.site-footer p')!.getBoundingClientRect().left }));
    check(`the footer text starts where the page content starts (${tag})`, Math.abs(lefts.main - lefts.footer) < 1, JSON.stringify(lefts));
    check(`the runs are named by what they show, not by a bare id (${tag})`, (await page.getByLabel('Run', { exact: true }).locator('option').allInnerTexts()).every((t) => /\(R\d\)$/.test(t) && !/^R\d:/.test(t)));

    // Replay without evidence: the diverged banner can be reached from the page.
    await page.getByText('Replay without some evidence').click();
    await page.getByLabel('DEP-0232').check();
    await page.getByRole('button', { name: 'Replay without the chosen items' }).click();
    await page.getByText(/Replayed without DEP-0232\. Diverged at step/).waitFor();
    check(`dropping a cited item shows the diverged banner (${tag})`, (await page.locator('.banner.is-diverged').count()) === 1);
    await page.getByRole('button', { name: 'Replay', exact: true }).click();
    await page.getByText('with no divergence from the recording').waitFor();
    check(`Replay returns to the unmodified recording (${tag})`, (await page.locator('.banner.is-diverged').count()) === 0);

    // A 429 is shown as a plain message with the wait, and the page stays usable.
    await page.route(/\/api\/replay\?run=R1$/, (route) => route.fulfill({ status: 429, headers: { 'retry-after': '37', 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 'rate_limited', message: 'Too many requests', retry_after_s: 37 } }) }));
    await page.getByRole('button', { name: 'Replay', exact: true }).click();
    await page.getByText(/Replay failed/).waitFor();
    const limited = await page.locator('#main').innerText();
    check(`a 429 on Replay says the address is limited and gives the wait (${tag})`, /Too many replays/.test(limited) && /37 seconds/.test(limited), limited.slice(0, 300));
    await page.unroute(/\/api\/replay\?run=R1$/);
    // The browser logs the intended 429 itself; it is not an error of the page.
    for (let k = s.errors.length - 1; k >= 0; k -= 1) if (/status of 429/.test(s.errors[k]!)) s.errors.splice(k, 1);
    check(`the run is still shown after a limited Replay (${tag})`, (await page.locator('.claims').count()) > 0);

    // R5 is labelled as a fixture run; R3 ends insufficient.
    await page.getByLabel('Run', { exact: true }).selectOption('R5');
    await page.waitForSelector('.banner.is-fixture');
    check(`R5 says it is a reviewer run on a fixture draft (${tag})`, (await page.locator('.banner.is-fixture').innerText()) === 'Reviewer run on a fixture draft, not an investigation.');
    await page.getByRole('tab', { name: 'Reviewer' }).click();
    check(`R5 shows the three objections (${tag})`, (await page.locator('.objection').count()) === 3, String(await page.locator('.objection').count()));
    if (vp.width !== 768) await shot(page, `investigation-r5-${vp.width}-reviewer`);
    await page.getByRole('tab', { name: 'RCA' }).click();
    await page.getByLabel('Run', { exact: true }).selectOption('R3');
    await page.waitForSelector('.outcome.tone-insufficient');
    check(`R3 shows insufficient evidence (${tag})`, (await page.locator('.outcome-sentence').innerText()).includes('evidence is insufficient'));
    await axe(page, tag);
    check(`no console errors (${tag})`, s.errors.length === 0, JSON.stringify(s.errors));
    await s.context.close();
  }

  // Reduced motion: nothing animates.
  const rm = await session(browser, VIEWPORTS[2], { reducedMotion: 'reduce' });
  await rm.page.goto(`${base}/`);
  await rm.page.waitForSelector('.claims');
  const animated = await rm.page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).animationName !== 'none' && parseFloat(getComputedStyle(e).animationDuration) > 0.01).length);
  check('reduced motion: no element runs an animation', animated === 0, String(animated));
  await rm.context.close();
}

async function workbenchAndCheck(browser: Browser, base: string): Promise<void> {
  for (const vp of VIEWPORTS) {
    const tag = `@${vp.width}`;
    const s = await session(browser, vp);
    const { page } = s;
    await page.goto(`${base}/workbench`);
    await metaTags(page, `/workbench ${tag}`);
    await page.getByRole('link', { name: /^Check this/ }).first().waitFor();
    if (vp.width !== 768) await shot(page, `workbench-${vp.width}`);
    check(`/workbench: the example query returned rows ${tag}`, (await page.getByRole('link', { name: /^Check this/ }).count()) > 0);
    const hs = await hscroll(page);
    check(`/workbench: no horizontal scroll ${tag}`, hs.doc <= 0 && hs.body <= 0, JSON.stringify(hs));
    for (const name of ['Logs', 'Metrics', 'Changes', 'Docs']) {
      await page.getByRole('tab', { name }).click();
      check(`/workbench: ${name} tab opens ${tag}`, (await page.getByRole('tab', { name }).getAttribute('aria-selected')) === 'true');
    }
    await page.getByRole('tab', { name: 'Rows' }).click();
    await axe(page, `/workbench ${tag}`);
    const tabbed = await tabTo(page, (f) => f.tag === 'A' || f.tag === 'BUTTON' || f.tag === 'INPUT' || f.tag === 'SELECT');
    check(`/workbench: a control takes keyboard focus with a visible outline ${tag}`, tabbed !== null && tabbed.outlineStyle !== 'none' && tabbed.outlineWidth !== '0px', JSON.stringify(tabbed));
    await page.getByRole('link', { name: /^Check this/ }).first().click();
    await page.waitForURL(/\/check\?id=/);
    await page.waitForSelector('#ck-id-0');
    check(`"Check this" opens the claim tester with the id filled in ${tag}`, ((await page.inputValue('#ck-id-0')) || '').length > 3);
    check(`/workbench: no console errors ${tag}`, s.errors.length === 0, JSON.stringify(s.errors));
    await s.context.close();

    const c = await session(browser, vp);
    await c.page.goto(`${base}/check`);
    await metaTags(c.page, `/check ${tag}`);
    await c.page.waitForFunction(() => {
      const t = document.querySelector('#ck-sentence');
      return t instanceof HTMLTextAreaElement && t.value.length > 10;
    });
    await c.page.getByText('quote found').first().waitFor();
    const hs2 = await hscroll(c.page);
    check(`/check: no horizontal scroll ${tag}`, hs2.doc <= 0 && hs2.body <= 0, JSON.stringify(hs2));
    const prefilled = await c.page.inputValue('#ck-sentence');
    check(`/check: prefilled with the R1 primary cause, and its quotes are found ${tag}`, prefilled.length > 30 && (await c.page.getByText('quote not found').count()) === 0, prefilled);
    if (vp.width !== 768) await shot(c.page, `check-${vp.width}`);
    await c.page.getByRole('button', { name: 'Swap in a fabricated quote' }).click();
    await c.page.getByText('quote not found').first().waitFor();
    const verdict = async (): Promise<string> => /(?:Kept|Downgraded|Removed): [^\n]*/.exec(await c.page.locator('#main').innerText())?.[0] ?? '(no verdict shown)';
    const afterSwap = await verdict();
    check(`/check: the claim keeps the support of its other real citations after one quote is fabricated ${tag}`, /^(?:Kept|Downgraded): /.test(afterSwap), afterSwap);
    check(`/check: the report says the failed citation was discarded and why the label stays ${tag}`, /1 citation failed and was discarded/.test(await c.page.locator('#main').innerText()));
    // Remove the last citations until only the fabricated first one is left.
    const remove = c.page.getByRole('button', { name: 'Remove one citation' });
    const citations = async (): Promise<number> => Number(/Citations \((\d+)\)/.exec(await c.page.locator('#main').innerText())?.[1] ?? '0');
    for (let n = 0; n < 8 && (await citations()) > 1; n += 1) {
      const before = await citations();
      await remove.click();
      await c.page.waitForFunction((k) => document.body.innerText.includes(`Citations (${k})`), before - 1);
    }
    const removed = await verdict();
    check(`/check: with only the fabricated quote left the claim is removed ${tag}`, /^Removed: /.test(removed) && (await c.page.getByText('quote not found').count()) > 0, `${removed} | citations ${await citations()}`);
    check(`/check: the page never says a claim is true ${tag}`, !/claim is true|proved|verified true/i.test(await c.page.locator('#main').innerText()));
    await c.page.getByRole('button', { name: 'Blame inventory-sync with real quotes' }).click();
    await c.page.waitForFunction(() => (document.querySelector('#ck-sentence') as HTMLTextAreaElement).value.includes('inventory-sync'));
    await c.page.waitForFunction(() => !document.body.innerText.includes('quote not found') && document.body.innerText.includes('quote found'), undefined, { timeout: 15_000 }).catch(() => undefined);
    check(`/check: the red-herring claim with real quotes passes the checker (its limit) ${tag}`, !(await c.page.locator('#main').innerText()).includes('quote not found'));
    await axe(c.page, `/check ${tag}`);
    check(`/check: no console errors ${tag}`, c.errors.length === 0, JSON.stringify(c.errors));
    await c.context.close();
  }

  // The planted markup is text, never an element (AC17).
  const x = await session(browser, VIEWPORTS[2]);
  await x.page.goto(`${base}/check?id=LOG-008741`);
  await x.page.waitForSelector('#ck-id-0');
  await x.page.waitForFunction(() => document.body.innerText.includes('onerror=alert(1)'), undefined, { timeout: 15_000 }).catch(() => undefined);
  const text = await x.page.locator('#main').innerText();
  check('the planted <img onerror> is visible as text on /check', text.includes('<img src=x onerror=alert(1)>'), text.slice(0, 300));
  check('no <img> element was created from it', (await x.page.locator('#main img').count()) === 0);
  check('no dialog fired', x.dialogs.length === 0, JSON.stringify(x.dialogs));
  await x.context.close();
}

// ---------------------------------------------------------------------------------------------
// Post-deploy subset

async function deployedChecks(browser: Browser, base: string): Promise<void> {
  const home = await session(browser, VIEWPORTS[2]);
  await home.page.goto(`${base}/`);
  await home.page.waitForSelector('.claims', { timeout: 30_000 });
  await metaTags(home.page, '/');
  check('/ shows the first run with its claims and the draft versus final strip', (await home.page.locator('.strip').count()) > 0 && (await home.page.locator('.claims').count()) > 0);
  await axe(home.page, '/ deployed');
  check('/ has no console errors', home.errors.length === 0, JSON.stringify(home.errors));
  await home.context.close();

  const replay = await fetch(`${base}/api/replay?run=R1`);
  const body = (await replay.json()) as { diverged: unknown; state: string };
  check('replaying R1 on the deployed site reports no divergence', replay.status === 200 && body.diverged === null && body.state === 'completed', `${replay.status} ${JSON.stringify(body.diverged)}`);
  const headers = replay;
  check('the deployed site sends frame-ancestors, X-Frame-Options and nosniff', /frame-ancestors/.test(headers.headers.get('content-security-policy') ?? '') && headers.headers.get('x-frame-options') === 'DENY' && headers.headers.get('x-content-type-options') === 'nosniff');
  const get = await fetch(`${base}/api/mcp`);
  check('GET /api/mcp is 405 on the deployed site', get.status === 405, String(get.status));
  await mcpClientChecks(base, null);
  const health = await fetch(`${base}/api/healthz`);
  check('/api/healthz answers ok', health.status === 200, String(health.status));

  const c = await session(browser, VIEWPORTS[2]);
  await c.page.goto(`${base}/check`);
  await c.page.getByText('quote found').first().waitFor({ timeout: 30_000 });
  check('/check loads prefilled and its quotes are found', (await c.page.inputValue('#ck-sentence')).length > 30);
  check('/check has no console errors', c.errors.length === 0, JSON.stringify(c.errors));
  await c.context.close();
}

// ---------------------------------------------------------------------------------------------
// Main

export async function main(argv: string[]): Promise<number> {
  const i = argv.indexOf('--url');
  const external = i >= 0 ? argv[i + 1] : undefined;
  let child: ChildProcess | undefined;
  let port = 0;
  let base = external?.replace(/\/$/, '') ?? '';
  let browser: Browser | undefined;
  const si = argv.indexOf('--shots');
  if (si >= 0 && argv[si + 1]) {
    shotsDir = argv[si + 1];
    mkdirSync(shotsDir, { recursive: true });
  }
  try {
    if (!external) {
      if (!existsSync(join(ROOT, '.next', 'BUILD_ID'))) {
        console.error('smoke: there is no build. Run `npm run build` first.');
        return 1;
      }
      port = await freePort();
      base = `http://127.0.0.1:${port}`;
      child = spawn(process.execPath, [join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', String(port), '-H', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
      const up = await waitFor(async () => (await portOpen(port)) && (await fetch(`${base}/api/healthz`).then((r) => r.ok).catch(() => false)), 60_000);
      if (!up) {
        console.error('smoke: the server did not start in 60 s');
        return 1;
      }
    }
    console.log(`smoke: ${base}`);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    if (external) {
      await deployedChecks(browser, base);
    } else {
      await apiChecks(base);
      await investigation(browser, base);
      await workbenchAndCheck(browser, base);
    }
  } catch (e) {
    check('the smoke test ran to the end', false, e instanceof Error ? (e.stack ?? e.message) : String(e));
  } finally {
    await browser?.close().catch(() => undefined);
    if (child) {
      stopServer(child);
      const closed = await waitFor(async () => !(await portOpen(port)), 10_000);
      check('the server was stopped and its port is closed', closed);
    }
  }
  console.log(`\nsmoke: ${passes} passed, ${failures} failed`);
  return failures === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
