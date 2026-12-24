import { notImplemented } from '../util/stable';
import type { PipelineResult } from './types';

/**
 * Replays one committed recording with the replay driver against the REAL tools (real store,
 * real MCP client, real policy, real checker). `drop` removes evidence ids from the store for
 * this run only (server-side, from a list of at most 10 ids), which makes tool results differ
 * from the recording: the run reports `diverged`, continues, and the checker re-checks.
 * Used by `/api/replay` and by `replay.test.ts`. Recordings come from `@rec`, never from fs.
 */
export function replayRun(_runId: string, _opts?: { drop?: string[] }): Promise<PipelineResult> {
  return notImplemented('replayRun');
}
