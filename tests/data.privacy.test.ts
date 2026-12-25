import { beforeAll, describe, expect, it } from 'vitest';
import { generateDataset } from '@/data/generate';
import type { Dataset } from '@/data/schema';

function* strings(v: unknown): Generator<string> {
  if (typeof v === 'string') yield v;
  else if (Array.isArray(v)) for (const x of v) yield* strings(x);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
    yield k;
    yield* strings(x);
  }
}

let ds: Dataset;
beforeAll(() => {
  ds = generateDataset().dataset;
});

describe('generated dataset holds no personal data', () => {
  it('driver names are fake and nothing in the dataset looks like contact data or a path', () => {
    for (const r of ds.tables.drivers) {
      expect(r.full_name).toMatch(/^Driver \d\d$/);
      expect(r.contact_ref).toMatch(/^REF-\d{4}$/);
    }
    const bad = /[\w.+-]+@[\w-]+\.[\w.]+|\b\d{3}[ -]\d{3,4}[ -]\d{4}\b|[A-Za-z]:\\|\/Users\/|\/home\//;
    for (const s of strings(ds)) expect(bad.test(s), s.slice(0, 80)).toBe(false);
  });
});
