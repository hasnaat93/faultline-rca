import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Spend ledger for real model calls (docs/plan.md section 4). The shared cap is US$5 per project;
 * the hard stop is US$4.50 and the recorder refuses to start a call past it. The file lives at
 * `evals/results/spend.json` and is written by scripts only (the hook blocks edits by hand).
 * Every function takes an optional file path so tests can use a temp file.
 */
export const SPEND_FILE = 'evals/results/spend.json';
export const CAP_USD = 5;
export const HARD_STOP_USD = 4.5;

export interface SpendEntry {
  at: string;
  label: string;
  costUsd: number;
  steps: number;
}

export interface SpendLedger {
  cap_usd: number;
  hard_stop_usd: number;
  total_usd: number;
  entries: SpendEntry[];
}

const defaultPath = (): string => join(dirname(fileURLToPath(import.meta.url)), '..', '..', SPEND_FILE);

/** Rounds to a tenth of a cent of a cent, so sums of small costs do not drift. */
const round = (n: number): number => Math.round(n * 1e6) / 1e6;

function empty(): SpendLedger {
  return { cap_usd: CAP_USD, hard_stop_usd: HARD_STOP_USD, total_usd: 0, entries: [] };
}

/** Reads the ledger; a missing file is an empty ledger. The total is recomputed from the entries, never trusted. */
export function readSpend(file: string = defaultPath()): SpendLedger {
  if (!existsSync(file)) return empty();
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<SpendLedger>;
  const entries = Array.isArray(raw.entries) ? raw.entries : [];
  for (const e of entries) {
    if (typeof e?.costUsd !== 'number' || !Number.isFinite(e.costUsd) || e.costUsd < 0) throw new Error('spend ledger has an entry with a bad costUsd');
  }
  return { cap_usd: CAP_USD, hard_stop_usd: HARD_STOP_USD, total_usd: round(entries.reduce((n, e) => n + e.costUsd, 0)), entries };
}

/** Throws if recorded spend plus `estimateUsd` would pass the hard stop. */
export function assertCanSpend(estimateUsd: number, file: string = defaultPath()): void {
  if (!Number.isFinite(estimateUsd) || estimateUsd < 0) throw new Error('spend estimate must be a non-negative number');
  const { total_usd } = readSpend(file);
  if (total_usd + estimateUsd > HARD_STOP_USD) {
    throw new Error(`spend hard stop: US$${total_usd.toFixed(4)} recorded plus US$${estimateUsd.toFixed(4)} would pass US$${HARD_STOP_USD.toFixed(2)}`);
  }
}

/** Appends one entry and writes the file (through a temporary file, so a crash cannot leave half a ledger). */
export function addSpend(entry: SpendEntry, file: string = defaultPath()): SpendLedger {
  if (!Number.isFinite(entry.costUsd) || entry.costUsd < 0) throw new Error('costUsd must be a non-negative number');
  const ledger = readSpend(file);
  ledger.entries.push({ at: entry.at, label: entry.label, costUsd: round(entry.costUsd), steps: entry.steps });
  ledger.total_usd = round(ledger.entries.reduce((n, e) => n + e.costUsd, 0));
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
  return ledger;
}
