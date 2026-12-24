import type { Dataset } from './schema';
import { SERIES, TABLE_NAMES } from './schema';
import type { Keys } from './keys';
import { METRIC_POINTS, METRIC_STEP_MIN, DATA_START, DATA_END } from '../util/time';
import { SEED } from './rng';

export interface Generated {
  dataset: Dataset;
  /** Every name in KEY_NAMES mapped to a real id. Used only by tests and evals. */
  keys: Keys;
}

/**
 * Builds the whole dataset from seed 20260314: background traffic from the seeded RNG, then the
 * scenario's planted events merged in, everything sorted with plain `<` comparison, log ids
 * assigned last (docs/plan.md 3.3). Stub: the generator work order fills this in.
 */
export function generateDataset(): Generated {
  const dataset: Dataset = {
    meta: {
      seed: SEED,
      start: DATA_START,
      end: DATA_END,
      stepMinutes: METRIC_STEP_MIN,
      synthetic: true,
      note: 'Synthetic data for an invented company. Nothing here is real.',
    },
    logs: [],
    metrics: Object.fromEntries(SERIES.map((s) => [s, new Array<number | null>(METRIC_POINTS).fill(null)])) as Dataset['metrics'],
    deploys: [],
    configChanges: [],
    tables: Object.fromEntries(TABLE_NAMES.map((t) => [t, []])) as unknown as Dataset['tables'],
    docs: [],
  };
  return { dataset, keys: {} as Keys };
}
