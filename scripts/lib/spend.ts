import { notImplemented } from '../../src/util/stable';

/**
 * Spend ledger for real model calls (docs/plan.md section 4). The shared cap is US$5 per project;
 * the hard stop is US$4.50 and the recorder refuses to start a call past it. The file lives at
 * `evals/results/spend.json` and is written by scripts only (the hook blocks edits by hand).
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

export function readSpend(): SpendLedger {
  return notImplemented('readSpend');
}

/** Throws if recorded spend plus `estimateUsd` would pass the hard stop. */
export function assertCanSpend(_estimateUsd: number): void {
  return notImplemented('assertCanSpend');
}

export function addSpend(_entry: SpendEntry): SpendLedger {
  return notImplemented('addSpend');
}
