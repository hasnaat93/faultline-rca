import type { Dataset } from './schema';
import { sha256Hex, stableStringify } from '../util/stable';

/**
 * Canonical byte form of a dataset: keys sorted, no whitespace, LF only, one trailing newline.
 * The pinned hash in `src/data/DATASET_HASH` is the SHA-256 of exactly this string, so it must
 * be identical on Windows and Linux. Do not change this function after the freeze point.
 */
export function serializeDataset(ds: Dataset): string {
  return stableStringify(ds) + '\n';
}

export function datasetHash(ds: Dataset): string {
  return sha256Hex(serializeDataset(ds));
}
