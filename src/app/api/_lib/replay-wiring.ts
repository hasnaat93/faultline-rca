import { RECORDINGS } from '@rec';
import { replayRunWith, type ReplayDeps } from '@/agent/replay-service';
import type { PipelineResult } from '@/agent/types';
import type { IncidentReport } from '@/data/schema';
import { getDataset, getStore } from '@/data/load';
import { datasetHash } from '@/data/serialize';
import { createStore } from '@/data/store';
import { connectInProcess } from '@/mcp/client';
import { getTaint } from '@/tools/injection-scan';
// A static import, so the bundler includes it (Vercel traces imports, not fs reads).
import incidentsJson from '../../../../data/incidents.json';

/**
 * The one place the hosted replay is assembled from its parts, so routes and tests can replace it
 * (`vi.mock('@/app/api/_lib/replay-wiring')`). It supplies the recordings, the bundled incident
 * reports, a store factory, the in-process MCP client factory and the injection-scan set to
 * `replayRunWith`, which runs the real loop, real tools and real checker against the recorded
 * model decisions.
 *
 * With no `drop` the shared store is used (the one `/api/tool` and `/api/mcp` use, with its dataset
 * hash and warm scan cache): an unmodified replay must see exactly what the recording saw, and
 * `list_sources` includes the dataset hash. With `drop` a fresh store is built for this call only,
 * with the same hash, so the one thing that differs is the dropped evidence.
 */
let hash: string | undefined;

const deps: ReplayDeps = {
  recordings: RECORDINGS,
  incidents: incidentsJson as unknown as IncidentReport[],
  createStore(dropIds) {
    if (dropIds.size === 0) return getStore();
    hash ??= datasetHash(getDataset());
    return createStore(getDataset(), { dropIds, datasetHash: hash });
  },
  connect: (store) => connectInProcess(store),
  taint: getTaint,
};

export function replayRun(runId: string, opts: { drop: readonly string[] }): Promise<PipelineResult> {
  return replayRunWith(deps, runId, { drop: opts.drop });
}
