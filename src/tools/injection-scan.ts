import { notImplemented } from '../util/stable';
import type { Store } from '../data/store';

/**
 * Heuristic scan for text that tries to instruct an AI investigator (docs/plan.md 3.5.1).
 * A small list of phrase patterns applied after normalising case, whitespace and separators.
 * It will miss paraphrases, other languages and split lines; `evals/adversarial-scan.json`
 * measures that and the README prints the misses.
 */
export function scanText(_text: string): Array<'possible_injection'> {
  return notImplemented('scanText');
}

/** Ids of every log line and document paragraph the scan flags. Cached per store. */
export function getTaint(_store: Store): ReadonlySet<string> {
  return notImplemented('getTaint');
}
