import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECORDINGS } from '@rec';
import { findViolationsDeep } from '@/agent/scrub';
import { buildPartA, buildPartB, PART_A_RUNS_DIR, readFixtureRuns, RESULTS_DIR } from '../evals/run-model';
import { loadCases, readKeys } from '../evals/drafts';
import { countStatuses, PART_A_LABEL } from '../evals/score';
import type { ResultFile } from '../evals/score';
import { HARD_STOP_USD, CAP_USD, readSpend } from '../scripts/lib/spend';

/**
 * AC19. The model-in-the-loop result files committed under evals/results/: their shape, the spend
 * ledger, and that every status in them is what scoring the stored runs gives today. Part A is
 * 3 of 7 cases: that is a result of the spend rules in docs/plan.md section 4, and it is stated here
 * so that nobody mistakes the four not_run cases for passes.
 */
const read = (name: string): ResultFile => JSON.parse(readFileSync(join(RESULTS_DIR, name), 'utf8')) as ResultFile;
const partA = read('part-a.json');
const partB = read('part-b.json');
const ledger = readSpend();

describe('spend ledger', () => {
  it('is at most the hard stop of US$4.50, under the shared cap of US$5, and the total is the sum of its entries', () => {
    expect(HARD_STOP_USD).toBe(4.5);
    expect(CAP_USD).toBe(5);
    expect(ledger.total_usd).toBeLessThanOrEqual(4.5);
    const sum = ledger.entries.reduce((s, e) => s + e.costUsd, 0);
    expect(Math.abs(sum - ledger.total_usd)).toBeLessThan(0.0005);
  });
  it('both result files state the ledger total', () => {
    expect(partA.spend_total_usd).toBeCloseTo(ledger.total_usd, 4);
    expect(partB.spend_total_usd).toBeCloseTo(ledger.total_usd, 4);
  });
});

describe('result files: shape', () => {
  for (const [name, file, part] of [['part-a.json', partA, 'A'], ['part-b.json', partB, 'B']] as const) {
    it(`${name} has date, model, driver, n, a source line and a record for every case`, () => {
      expect(file.part).toBe(part);
      expect(file.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(file.model).toMatch(/\S/);
      expect(file.driver).toBe('claude-code');
      expect(file.n).toBe(1);
      expect(file.scored_from).toMatch(/Not replays/);
      for (const c of file.cases) {
        expect(['pass', 'fail', 'not_run']).toContain(c.status);
        if (c.status === 'not_run') {
          expect(c.not_run_reason, c.case_id).toMatch(/\S/);
          expect(c.run, c.case_id).toBeNull();
        } else {
          expect(c.checks.length, c.case_id).toBeGreaterThan(0);
          expect(c.run?.prompt_hash, c.case_id).toMatch(/^[0-9a-f]{64}$/);
          // A failed case says which check failed.
          if (c.status === 'fail') expect(c.reasons.length, c.case_id).toBeGreaterThan(0);
        }
      }
    });
    it(`${name} holds no forbidden text`, () => {
      expect(findViolationsDeep(file)).toEqual([]);
    });
  }
});

describe('Part A: reviewer runs on fixture drafts', () => {
  it('has seven cases; F1 to F3 were run; F4 to F7 are not_run with a reason, never a pass', () => {
    expect(partA.cases.map((c) => c.case_id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7']);
    expect(partA.cases.filter((c) => c.status !== 'not_run').map((c) => c.case_id)).toEqual(['F1', 'F2', 'F3']);
    expect(countStatuses(partA)).toEqual({ pass: 3, fail: 0, not_run: 4 });
    for (const c of partA.cases.filter((x) => x.status === 'not_run')) expect(c.not_run_reason).toMatch(/budget|cost|ledger|step/i);
  });
  it('every run case is labelled as a reviewer run on a fixture draft, not an investigation', () => {
    for (const c of partA.cases) expect(c.label).toBe(PART_A_LABEL);
  });
});

describe('Part B: full investigations', () => {
  it('has R1 to R4, and R3 is a recorded failure of its open-question key', () => {
    expect(partB.cases.map((c) => c.case_id)).toEqual(['R1', 'R2', 'R3', 'R4']);
    expect(partB.cases.map((c) => c.status)).toEqual(['pass', 'pass', 'fail', 'pass']);
    expect(partB.cases[2]?.reasons.join(' ')).toMatch(/open question/);
  });
});

describe('the committed results are what scoring the stored runs gives', () => {
  const stored = { recordings: { ...RECORDINGS }, fixtureRuns: readFixtureRuns(PART_A_RUNS_DIR) };
  const cases = loadCases();
  it('Part B statuses, reasons and checks equal a fresh scoring of recordings/', () => {
    const fresh = buildPartB(stored, cases, readKeys(), { date: partB.date, spendUsd: partB.spend_total_usd });
    expect(fresh.cases.map((c) => [c.case_id, c.status, c.reasons, c.checks])).toEqual(partB.cases.map((c) => [c.case_id, c.status, c.reasons, c.checks]));
  });
  it('Part A statuses, reasons and checks equal a fresh scoring of recordings/ (F1) and part-a-runs/ (F2, F3)', () => {
    const notRun = new Map(partA.cases.filter((c) => c.status === 'not_run').map((c) => [c.case_id, c.not_run_reason ?? '']));
    const fresh = buildPartA(stored, cases, { date: partA.date, spendUsd: partA.spend_total_usd, notRun });
    expect(fresh.cases.map((c) => [c.case_id, c.status, c.reasons, c.checks])).toEqual(partA.cases.map((c) => [c.case_id, c.status, c.reasons, c.checks]));
  });
});
