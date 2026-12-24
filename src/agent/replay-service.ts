import type { EvidenceClient } from '../mcp/client';
import type { IncidentReport } from '../data/schema';
import type { Store } from '../data/store';
import { createReplayDriver } from './drivers/replay';
import { LIMITS_REPLAY, type Limits } from './limits';
import { runPipeline } from './pipeline';
import type { Recording } from './recording';
import type { PipelineResult } from './types';

/**
 * Replays one committed recording with the replay driver against the REAL tools (real store,
 * real MCP client, real policy, real checker). `drop` removes evidence ids from the store for
 * this run only (at most `MAX_DROP_IDS`; semantics in `src/data/drop.ts`), which makes tool results
 * differ from the recording: the run reports `diverged`, continues, and the checker re-checks.
 *
 * Nothing here imports a tool handler or an MCP implementation: the caller injects them, so this
 * module stays inside the loop's import rule. The thin wrapper that wires the bundled recordings
 * (`@rec`), the bundled dataset, the in-process MCP client and the injection-scan taint set lives
 * in `src/app/api/_lib/replay-wiring.ts`. Only the model's decisions are replayed.
 */
export const MAX_DROP_IDS = 10;
const MAX_ID_CHARS = 80;

export interface ReplayDeps {
  /** Recordings by run id (`RECORDINGS` from `@rec`). Looked up by own key only. */
  recordings: Readonly<Record<string, Recording | undefined>>;
  /** Incident reports by id (the bundled `data/incidents.json`). A recording stores only id, title and message. */
  incidents: readonly IncidentReport[];
  /** A fresh store for this run with `dropIds` removed (`createStore(getDataset(), { dropIds })`). */
  createStore(dropIds: ReadonlySet<string>): Store;
  /** An in-process MCP client over that store. The service closes it. */
  connect(store: Store): Promise<EvidenceClient>;
  /** Ids flagged by the injection scan for that store (`getTaint(store)`). */
  taint(store: Store): ReadonlySet<string>;
  /** Defaults to `LIMITS_REPLAY`. */
  limits?: Limits;
}

export type ReplayErrorCode = 'unknown_run' | 'unknown_incident' | 'too_many_drops' | 'bad_drop_id';

/** A caller mistake, not a run failure. The API maps it to a 4xx. */
export class ReplayError extends Error {
  constructor(
    readonly code: ReplayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ReplayError';
  }
}

export async function replayRunWith(deps: ReplayDeps, runId: string, opts: { drop?: readonly string[] } = {}): Promise<PipelineResult> {
  const recording = Object.hasOwn(deps.recordings, runId) ? deps.recordings[runId] : undefined;
  if (!recording) throw new ReplayError('unknown_run', 'No such recording.');

  const dropIds = new Set<string>();
  for (const id of opts.drop ?? []) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_CHARS) throw new ReplayError('bad_drop_id', 'A dropped id must be a short non-empty string.');
    dropIds.add(id);
  }
  if (dropIds.size > MAX_DROP_IDS) throw new ReplayError('too_many_drops', `At most ${MAX_DROP_IDS} ids can be dropped.`);

  const incident = deps.incidents.find((i) => i.id === recording.incident.id);
  if (!incident) throw new ReplayError('unknown_incident', 'The recording names an incident that is not bundled.');

  const store = deps.createStore(dropIds);
  const client = await deps.connect(store);
  try {
    return await runPipeline({
      runId,
      mode: recording.meta.mode,
      incident,
      ...(recording.fixture_draft ? { fixtureDraft: recording.fixture_draft } : {}),
      driver: createReplayDriver(recording),
      client,
      store,
      taint: deps.taint(store),
      limits: deps.limits ?? LIMITS_REPLAY,
    });
  } finally {
    await client.close();
  }
}
