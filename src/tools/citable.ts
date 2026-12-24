import type { CitableItem } from '../contract/types';

/** Wraps an id and canonical text as a citable item; adds `scan` only if the injection scan flagged the id. */
export function citable(id: string, text: string, taint: ReadonlySet<string>): CitableItem {
  return taint.has(id) ? { id, text, scan: ['possible_injection'] } : { id, text };
}
