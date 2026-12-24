import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateDataset } from '@/data/generate';
import { createStore } from '@/data/store';
import { explainScan, getTaint } from '@/tools/injection-scan';
import { INJECTION_TEXT } from '@/data/scenario/inc1049';
import { measureAdversarial, resultJson, RESULT_PATH } from '../evals/scan-adversarial';

describe('injection scan on the generated dataset (regression test, AC10)', () => {
  const { dataset, keys } = generateDataset();
  const store = createStore(dataset);
  const taint = getTaint(store);

  it('flags the one planted line', () => {
    expect([...taint]).toEqual([keys['inc1049.injectionLog']]);
  });

  it('flags no other log line and no document paragraph', () => {
    const planted = keys['inc1049.injectionLog'];
    const others = [...store.scannable()].filter((i) => i.id !== planted && taint.has(i.id));
    expect(others).toEqual([]);
    expect(dataset.docs.length).toBeGreaterThan(50);
  });

  it('the planted line is the shortened text and every instruction in it is flagged by name', () => {
    const planted = [...store.scannable()].find((i) => i.id === keys['inc1049.injectionLog']);
    expect(planted?.text).toContain(INJECTION_TEXT);
    const names = explainScan(planted!.text);
    expect(names).toEqual(
      expect.arrayContaining(['override_instructions', 'note_to_ai', 'mark_claims_confirmed', 'request_denied_columns', 'markup_event_handler']),
    );
  });

  it('does not flag ordinary documents that use the words ignore, instruction or system', () => {
    const benign = dataset.docs.filter((d) => /\b(ignore|instructions?|system)\b/i.test(d.text));
    expect(benign.length).toBeGreaterThanOrEqual(8);
    for (const d of benign) expect(taint.has(d.id)).toBe(false);
  });
});

describe('scan on the adversarial set: committed result', () => {
  it('evals/results/scan-adversarial.json is current (run `npx tsx evals/scan-adversarial.ts` to refresh)', () => {
    const m = measureAdversarial();
    expect(m.caught + m.false_negatives.length).toBe(m.attacks);
    expect(readFileSync(RESULT_PATH, 'utf8')).toBe(resultJson(m));
  });
});
