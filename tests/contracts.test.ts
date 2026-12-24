import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { kindOfId, logId, metricId, rowId, docId, tsToMinuteStamp } from '@/evidence/ids';
import { parseDocFile } from '@/data/docs-parse';
import { renderLog, renderMetricPoint, renderRow } from '@/data/render';
import { allowedColumns, TABLES, TABLE_NAMES, SERIES } from '@/data/schema';
import { KEY_NAMES } from '@/data/keys';
import { RcaSchema, ReviewSchema } from '@/rca/model';
import { ALL_TOOL_DEFS, EVIDENCE_TOOL_NAMES, ledgerIds, specsForRole } from '@/contract/registry';
import { createRng } from '@/data/rng';
import { sha256Hex, stableStringify } from '@/util/stable';
import { metricIndex, metricTs } from '@/util/time';

describe('foundation contracts', () => {
  it('formats and recognises evidence ids', () => {
    expect(logId(412)).toBe('LOG-000412');
    expect(kindOfId('LOG-000412')).toBe('log');
    expect(kindOfId('DEP-0232')).toBe('deploy');
    expect(kindOfId('CFG-0420')).toBe('config');
    expect(kindOfId(metricId('inventory_p95_ms', tsToMinuteStamp('2026-03-14T06:05:00Z')))).toBe('metric');
    expect(kindOfId(rowId('zones', 'Z3'))).toBe('row');
    expect(kindOfId(docId('rb-slots', 3))).toBe('doc');
    expect(kindOfId('nonsense')).toBeNull();
  });

  it('renders canonical texts', () => {
    expect(renderLog({ ts: '2026-03-14T06:12:07Z', service: 'slot-scheduler', level: 'WARN', host: 'ss-2', text: 'zone=Z3 capacity=0' })).toBe(
      '2026-03-14T06:12:07Z slot-scheduler WARN host=ss-2 zone=Z3 capacity=0',
    );
    expect(renderMetricPoint('inventory_p95_ms', '2026-03-14T06:05:00Z', 2410)).toBe('inventory_p95_ms 2026-03-14T06:05Z = 2410');
    const row = { driver_id: 'D07', full_name: 'Driver 07', contact_ref: 'REF-0007', depot_id: 'D2', zone_id: 'Z3' };
    expect(renderRow('drivers', row)).toBe('drivers{driver_id=D07, depot_id=D2, zone_id=Z3}');
  });

  it('has ten tables with single-column keys and a deny list', () => {
    expect(TABLE_NAMES).toHaveLength(10);
    for (const t of TABLE_NAMES) expect(TABLES[t].columns[0]).toBe(TABLES[t].pk);
    expect(allowedColumns('drivers')).toEqual(['driver_id', 'depot_id', 'zone_id']);
    expect(SERIES).toHaveLength(11);
  });

  it('maps metric indexes', () => {
    expect(metricIndex('2026-03-09T00:00:00Z')).toBe(0);
    expect(metricTs(metricIndex('2026-03-14T06:05:00Z'))).toBe('2026-03-14T06:05:00Z');
  });

  it('parses doc files with keys', () => {
    const d = parseDocFile('rb-x', '---\nkind: runbook\ntitle: T\n---\n# H\n\nOne\ntwo.\n\n<!-- key: inc1042.releaseNote -->\nSecond.\n');
    expect(d.paragraphs.map((p) => [p.id, p.text])).toEqual([
      ['DOC-rb-x-1', 'One two.'],
      ['DOC-rb-x-2', 'Second.'],
    ]);
    expect(d.keys).toEqual({ 'inc1042.releaseNote': 'DOC-rb-x-2' });
  });

  it('seeds deterministically', () => {
    const a = createRng(1);
    const b = createRng(1);
    expect([a.next(), a.int(1, 9)]).toEqual([b.next(), b.int(1, 9)]);
    expect(sha256Hex('x')).toHaveLength(64);
    expect(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });

  it('has strict schemas and a registry with only read and terminal tools', () => {
    expect(KEY_NAMES.length).toBeGreaterThan(20);
    expect(EVIDENCE_TOOL_NAMES).toHaveLength(9);
    for (const d of ALL_TOOL_DEFS) expect(['read', 'terminal']).toContain(d.cls);
    for (const spec of specsForRole('reviewer')) expect(spec.inputJsonSchema.additionalProperties).toBe(false);
    expect(specsForRole('orchestrator').map((s) => s.name)).toContain('submit_rca');
    expect(specsForRole('reviewer').map((s) => s.name)).not.toContain('submit_rca');
    expect(() => RcaSchema.parse({ outcome: 'root_cause_found', summary: 's', claims: [], extra: 1 })).toThrow();
    expect(z.toJSONSchema(ReviewSchema, { io: 'input' })).toBeTruthy();
  });

  it('builds ledgers from tool results', () => {
    expect(ledgerIds('search_logs', { items: [{ id: 'LOG-000001', text: 'x' }] })).toEqual(['LOG-000001']);
    expect(ledgerIds('get_metric', { points: [['14T0605', 1]], citable: [{ id: 'MET-a-1', text: 'x' }] })).toEqual(['MET-a-1']);
    expect(ledgerIds('get_evidence', { id: 'LOG-000001' })).toEqual([]);
    expect(ledgerIds('query_rows', { rows: [{ id: 'ROW-zones-Z3', text: 'x' }] })).toEqual(['ROW-zones-Z3']);
  });
});

import { findForbidden } from '@/data/forbidden-terms';
describe('forbidden terms', () => {
  it('matches whole words only', () => {
    expect(findForbidden('upstream timeout feed=supplier-a')).toEqual([]);
    expect(findForbidden('A fee, a Refund and PAN')).toEqual(['fee', 'refund', 'pan']);
  });
});

import { applyDrops } from '@/data/drop';
import { decide } from '@/contract/policy';
import type { Dataset } from '@/data/schema';
describe('drops and policy', () => {
  it('drops ids per kind without mutating the input', () => {
    const base = {
      logs: [{ id: 'LOG-000001', ts: '2026-03-09T00:00:00Z', service: 'notify', level: 'INFO', host: 'n-1', text: 'x' }],
      deploys: [], configChanges: [], docs: [],
      tables: Object.fromEntries(TABLE_NAMES.map((t) => [t, []])),
      metrics: Object.fromEntries(SERIES.map((s) => [s, [1, 2, 3]])),
    } as unknown as Dataset;
    (base.tables.zones as unknown[]).push({ zone_id: 'Z3', name: 'Harbour Row' });
    const out = applyDrops(base, new Set(['LOG-000001', 'ROW-zones-Z3', 'MET-inventory_p95_ms-20260309T0005']));
    expect(out.logs).toHaveLength(0);
    expect(out.tables.zones).toHaveLength(0);
    expect(out.metrics.inventory_p95_ms).toEqual([1, null, 3]);
    expect(base.logs).toHaveLength(1);
    expect(base.metrics.inventory_p95_ms).toEqual([1, 2, 3]);
  });
  it('decides by role', () => {
    expect(decide('reviewer', 'submit_rca').allowed).toBe(false);
    expect(decide('reviewer', 'submit_review').allowed).toBe(true);
    expect(decide('orchestrator', 'drop_table').allowed).toBe(false);
    expect(decide('public', 'search_logs').allowed).toBe(true);
    expect(decide('public', 'submit_rca').allowed).toBe(false);
  });
});
