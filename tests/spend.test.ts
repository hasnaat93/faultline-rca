import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addSpend, assertCanSpend, HARD_STOP_USD, readSpend } from '../scripts/lib/spend';

let dir = '';
let file = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'faultline-spend-'));
  file = join(dir, 'results', 'spend.json');
  mkdirSync(join(dir, 'results'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('spend ledger', () => {
  it('a missing file is an empty ledger with the caps', () => {
    expect(readSpend(file)).toEqual({ cap_usd: 5, hard_stop_usd: 4.5, total_usd: 0, entries: [] });
  });

  it('adds entries, sums them without float drift and writes valid JSON', () => {
    addSpend({ at: '2026-12-24T10:00:00Z', label: 'a', costUsd: 0.0149, steps: 1 }, file);
    const l = addSpend({ at: '2026-12-24T10:01:00Z', label: 'b', costUsd: 0.0508, steps: 1 }, file);
    expect(l.total_usd).toBe(0.0657);
    expect(JSON.parse(readFileSync(file, 'utf8')).entries).toHaveLength(2);
    expect(readSpend(file).total_usd).toBe(0.0657);
  });

  it('recomputes the total from the entries instead of trusting the file', () => {
    addSpend({ at: 't', label: 'a', costUsd: 1, steps: 1 }, file);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.total_usd = 0;
    writeFileSync(file, JSON.stringify(raw));
    expect(readSpend(file).total_usd).toBe(1);
  });

  it('refuses a call that would pass the hard stop, and allows one that lands exactly on it', () => {
    addSpend({ at: 't', label: 'a', costUsd: 4.4, steps: 10 }, file);
    expect(() => assertCanSpend(0.11, file)).toThrow(/hard stop/);
    expect(() => assertCanSpend(HARD_STOP_USD - 4.4, file)).not.toThrow();
  });

  it('rejects negative or non-finite amounts and a corrupt entry', () => {
    expect(() => addSpend({ at: 't', label: 'a', costUsd: -1, steps: 1 }, file)).toThrow();
    expect(() => addSpend({ at: 't', label: 'a', costUsd: Number.NaN, steps: 1 }, file)).toThrow();
    expect(() => assertCanSpend(-1, file)).toThrow();
    writeFileSync(file.replace('spend.json', 'x.json'), '{"entries":[{"costUsd":"1"}]}');
    expect(() => readSpend(file.replace('spend.json', 'x.json'))).toThrow(/bad costUsd/);
  });
});
