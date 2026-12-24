import type { Dataset } from './schema';
import { TABLES } from './schema';
import { METRIC_ID_RE, ROW_ID_RE } from '../evidence/ids';
import { metricIndex } from '../util/time';

/**
 * What "dropping evidence ids" means (used by `/api/replay` with `drop` and by `replay.test.ts`).
 * Returns a copy of the dataset with the ids removed; the input is never mutated. Per kind:
 *   LOG-, DEP-, CFG-, DOC-  the item is gone: not found by search, `get_evidence` says not_found,
 *                           it is not a neighbour in `get_log_context`, not scanned.
 *   ROW-<table>-<pk>        the row is gone from its table.
 *   MET-<series>-<stamp>    that 5 minute point becomes null (no data), so it is no longer a
 *                           citable change point and `get_evidence` says not_found.
 * Unknown ids are ignored. `createStore` applies this first when given `dropIds`.
 */
export function applyDrops(dataset: Dataset, dropIds: ReadonlySet<string>): Dataset {
  if (dropIds.size === 0) return dataset;
  const out: Dataset = {
    ...dataset,
    logs: dataset.logs.filter((l) => !dropIds.has(l.id)),
    deploys: dataset.deploys.filter((d) => !dropIds.has(d.id)),
    configChanges: dataset.configChanges.filter((c) => !dropIds.has(c.id)),
    docs: dataset.docs.filter((d) => !dropIds.has(d.id)),
    tables: { ...dataset.tables },
    metrics: { ...dataset.metrics },
  };
  for (const id of dropIds) {
    const row = ROW_ID_RE.exec(id);
    if (row && row[1] && row[1] in TABLES) {
      const table = row[1] as keyof typeof TABLES;
      const pk = TABLES[table].pk;
      out.tables[table] = out.tables[table].filter((r) => `ROW-${table}-${String(r[pk])}` !== id);
      continue;
    }
    const met = METRIC_ID_RE.exec(id);
    if (met && met[1] && met[1] in out.metrics && met[2]) {
      const series = met[1] as keyof Dataset['metrics'];
      const s = met[2]; // YYYYMMDDTHHMM
      const ts = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:00Z`;
      const i = metricIndex(ts);
      const arr = out.metrics[series];
      if (i >= 0 && i < arr.length && arr[i] !== null) {
        const copy = arr.slice();
        copy[i] = null;
        out.metrics[series] = copy;
      }
    }
  }
  return out;
}
