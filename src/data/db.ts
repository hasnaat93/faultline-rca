import { notImplemented } from '../util/stable';
import type { Dataset, Row } from './schema';

/**
 * The ONLY module that imports `node:sqlite`. If the module is missing on Vercel's runtime, this
 * file is swapped for a `sql.js` version with the same exports and nothing else changes.
 */
export interface ReadOnlyDb {
  /** Runs a SELECT with bound parameters under the authorizer. */
  all(sql: string, params: ReadonlyArray<string | number | null>): Row[];
}

/** Creates the in-memory database from a dataset and installs the authorizer. */
export function openDb(_dataset: Dataset): ReadOnlyDb {
  return notImplemented('openDb');
}
