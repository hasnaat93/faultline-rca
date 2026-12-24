import type { Dataset } from './schema';
import dataset from './generated/dataset.json';
import type { Store } from './store';
import { createStore } from './store';

/**
 * The bundled dataset, imported statically so Vercel's file tracing includes it (never read
 * with fs at runtime). `npm run data` creates the file before dev, build, test and typecheck.
 */
export function getDataset(): Dataset {
  return dataset as unknown as Dataset;
}

let cached: Store | undefined;
/** One store per process. Tests that need isolation call `createStore(getDataset())` themselves. */
export function getStore(): Store {
  cached ??= createStore(getDataset());
  return cached;
}
