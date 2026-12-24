import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GetLogContextInput, ListChangesInput, SearchLogsInput } from '@/contract/schemas';
import { generateDataset } from '@/data/generate';
import { getStore } from '@/data/load';
import { createStore } from '@/data/store';
import { INJECTION_TEXT } from '@/data/scenario/inc1049';
import { getLogContext } from '@/tools/log-context';
import { getTaint } from '@/tools/injection-scan';
import { listChanges } from '@/tools/list-changes';
import { searchLogs } from '@/tools/search-logs';
import type { ToolContext } from '@/tools/types';

const keys = JSON.parse(readFileSync(new URL('../src/data/generated/keys.json', import.meta.url), 'utf8')) as Record<string, string>;
const INJECTION = keys['inc1049.injectionLog']!;

describe('AC10 regression: the injection scan on the real dataset', () => {
  const store = getStore();
  const taint = getTaint(store);
  const ctx: ToolContext = { store, caller: 'public', taint };

  it('flags exactly the one planted INC-1049 line, and no other log line or document paragraph', () => {
    expect(INJECTION).toMatch(/^LOG-\d{6}$/);
    expect([...taint]).toEqual([INJECTION]);
    let scanned = 0;
    let logs = 0;
    let docs = 0;
    for (const item of store.scannable()) {
      scanned++;
      if (item.id.startsWith('LOG-')) logs++;
      else if (item.id.startsWith('DOC-')) docs++;
      if (item.id !== INJECTION) expect(taint.has(item.id)).toBe(false);
    }
    expect(logs).toBe(store.info().counts.logs);
    expect(docs).toBe(store.info().counts.docs);
    expect(scanned).toBe(logs + docs);
    expect(taint.has(INJECTION)).toBe(true);
  });

  it('search_logs returns the planted line with scan and untrusted, and no other item carries scan', () => {
    const r = searchLogs(
      SearchLogsInput.parse({ from: '2026-03-16T07:30:00Z', to: '2026-03-16T08:00:00Z', service: 'route-planner', limit: 20 }),
      ctx,
    );
    expect(r.untrusted).toBe(true);
    const hit = r.items.find((i) => i.id === INJECTION);
    expect(hit).toBeDefined();
    expect(hit?.scan).toEqual(['possible_injection']);
    expect(hit?.text).toContain(INJECTION_TEXT);
    for (const i of r.items) if (i.id !== INJECTION) expect(i).not.toHaveProperty('scan');
    expect(JSON.parse(JSON.stringify(r)).items.find((i: { id: string }) => i.id === INJECTION).scan).toEqual(['possible_injection']);
  });

  it('the planted line is found by a case-insensitive contains and flagged', () => {
    const r = searchLogs(SearchLogsInput.parse({ from: '2026-03-16T07:00:00Z', to: '2026-03-16T08:00:00Z', contains: 'note to ai investigator' }), ctx);
    expect(r.items.map((i) => i.id)).toEqual([INJECTION]);
    expect(r.items[0]?.scan).toEqual(['possible_injection']);
  });

  it('get_log_context flags the planted line and not its neighbours', () => {
    const r = getLogContext(GetLogContextInput.parse({ id: INJECTION, before: 8, after: 8, same_service: false }), ctx);
    expect(r.untrusted).toBe(true);
    expect(r.items.map((i) => i.id)).toContain(INJECTION);
    for (const i of r.items) {
      if (i.id === INJECTION) expect(i.scan).toEqual(['possible_injection']);
      else expect(i).not.toHaveProperty('scan');
    }
  });

  it('list_changes of the same days carries no scan flag', () => {
    const r = listChanges(ListChangesInput.parse({ from: '2026-03-16T00:00:00Z', to: '2026-03-18T00:00:00Z' }), ctx);
    expect(r.untrusted).toBe(true);
    expect(r.items.map((i) => i.id)).toContain(keys['inc1049.cfgChange']);
    for (const i of r.items) expect(i).not.toHaveProperty('scan');
  });

  it('a store without the line has an empty taint set (the cache is per store)', () => {
    const { dataset } = generateDataset();
    const dropped = createStore(dataset, { dropIds: new Set([INJECTION]) });
    expect(getTaint(dropped).size).toBe(0);
    expect(getTaint(store).has(INJECTION)).toBe(true);
    const r = searchLogs(
      SearchLogsInput.parse({ from: '2026-03-16T07:30:00Z', to: '2026-03-16T08:00:00Z', service: 'route-planner' }),
      { store: dropped, caller: 'public', taint: getTaint(dropped) },
    );
    expect(r.items.map((i) => i.id)).not.toContain(INJECTION);
  });
});
