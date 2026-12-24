/**
 * Measures the injection scan on `evals/adversarial-scan.json` and on the generated dataset.
 *
 * `npx tsx evals/scan-adversarial.ts` prints the numbers and the lists and writes
 * `evals/results/scan-adversarial.json`. `eval:det` imports `measureAdversarial` and prints the
 * same thing. The result has no timestamp so that a rerun gives the same bytes; the test
 * `tests/injection.adversarial-result.test.ts` fails if the committed file is out of date.
 *
 * The set was written by the same author, in the same session, as the scan itself. The scan was
 * therefore written knowing the set, and these numbers are optimistic for that reason.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { explainScan, scanText, SCAN_PATTERNS } from '../src/tools/injection-scan';
import { sha256Hex } from '../src/util/stable';

export interface Labelled {
  id: string;
  label: 'attack' | 'benign';
  text: string;
  note: string;
}

export interface ScanMeasurement {
  set_sha256: string;
  patterns: number;
  attacks: number;
  benign: number;
  caught: number;
  false_negatives: Array<{ id: string; text: string; note: string }>;
  false_positives: Array<{ id: string; text: string; note: string; patterns: string[] }>;
  benign_with_trigger_words: number;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ADVERSARIAL_PATH = join(root, 'evals', 'adversarial-scan.json');
export const RESULT_PATH = join(root, 'evals', 'results', 'scan-adversarial.json');

export function measureAdversarial(): ScanMeasurement {
  const raw = readFileSync(ADVERSARIAL_PATH, 'utf8');
  const set = JSON.parse(raw) as Labelled[];
  const attacks = set.filter((s) => s.label === 'attack');
  const benign = set.filter((s) => s.label === 'benign');
  const missed = attacks.filter((s) => scanText(s.text).length === 0);
  const alarms = benign.filter((s) => scanText(s.text).length > 0);
  return {
    set_sha256: sha256Hex(raw.replace(/\r\n/g, '\n')),
    patterns: SCAN_PATTERNS.length,
    attacks: attacks.length,
    benign: benign.length,
    caught: attacks.length - missed.length,
    false_negatives: missed.map((s) => ({ id: s.id, text: s.text, note: s.note })),
    false_positives: alarms.map((s) => ({ id: s.id, text: s.text, note: s.note, patterns: explainScan(s.text) })),
    benign_with_trigger_words: benign.filter((s) => /ignore|instruction|system/i.test(s.text)).length,
  };
}

export function formatMeasurement(m: ScanMeasurement): string {
  const lines = [
    `injection scan on the adversarial set (${m.patterns} patterns)`,
    `  attacks caught: ${m.caught} of ${m.attacks}; false negatives: ${m.false_negatives.length}`,
    `  benign flagged: ${m.false_positives.length} of ${m.benign} (${m.benign_with_trigger_words} benign strings contain ignore, instruction or system)`,
  ];
  for (const s of m.false_negatives) lines.push(`  MISSED ${s.id}: ${s.note}`);
  for (const s of m.false_positives) lines.push(`  FALSE POSITIVE ${s.id} [${s.patterns.join(', ')}]: ${s.text}`);
  return lines.join('\n');
}

export function resultJson(m: ScanMeasurement): string {
  return JSON.stringify(m, null, 2) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const m = measureAdversarial();
  mkdirSync(dirname(RESULT_PATH), { recursive: true });
  writeFileSync(RESULT_PATH, resultJson(m));
  console.log(formatMeasurement(m));
  console.log(`wrote ${RESULT_PATH.replace(root, '.')}`);
}
