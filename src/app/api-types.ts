import type { CheckedClaim, CheckReport, Label } from '../rca/model';
import type { Citation } from '../rca/model';
import type { RecordingMeta } from '../agent/recording';
import type { ToolErrorBody } from '../contract/types';

/**
 * JSON shapes of the hosted API. All errors are `ApiError` with a generic message: no stack, no path.
 *
 *  GET  /api/runs              -> RunsResponse
 *  GET  /api/replay?run=R1     -> PipelineResult (src/agent/types.ts). Cacheable:
 *                                 `Cache-Control: public, s-maxage=3600, stale-while-revalidate=86400`
 *  POST /api/replay {run, drop?: string[]} -> PipelineResult (computed per request, at most 10 dropped ids, not cached)
 *  POST /api/tool/<name>  body = the tool's input -> ToolApiResponse (evidence tools only, caller `public`)
 *  POST /api/check        body = CheckRequest -> CheckResponse (R1 orchestrator ledger, held server-side)
 *  POST /api/mcp          MCP over HTTP (stateless, JSON responses); GET and DELETE -> 405
 *  GET  /api/healthz      -> { ok: true }
 * Limits: body at most 16 KB; 30 tool calls, 30 plain replays and 6 replays with dropped ids per minute per IP (in memory, best effort);
 * `maxDuration` 10 s. 429 carries `retry_after_s` and a `Retry-After` header.
 */
export interface ApiError {
  error: { code: 'bad_request' | 'not_found' | 'rate_limited' | 'too_large' | 'method_not_allowed' | 'internal'; message: string; retry_after_s?: number };
}

export interface RunSummary {
  run_id: string;
  incident_id: string;
  title: string;
  /** The reporter's message as stored in the recording (tests/recordings.outcomes.test.ts checks it equals data/incidents.json). */
  reporter_message: string;
  label: string;
  meta: RecordingMeta;
  state: string;
}
export interface RunsResponse {
  runs: RunSummary[];
}

/** `/api/tool/<name>` returns the tool body as is on success (HTTP 200) and `ToolErrorBody` with HTTP 400 on invalid input or policy denial. */
export type ToolApiResponse = Record<string, unknown> | ToolErrorBody;

export interface CheckRequest {
  label: Label;
  /** At most 4 citations. */
  citations: Citation[];
  /** Skip the seen-in-run rule to show what changes without it. */
  ignore_seen?: boolean;
}

export interface CheckResponse {
  claim: Pick<CheckedClaim, 'citations' | 'given_label' | 'label' | 'status' | 'history'>;
  report: Pick<CheckReport, 'ledger_kind' | 'counts' | 'rules'>;
  /** Rules that fired, with the fixed wording from `RULE_TEXT`. */
  rules: Array<{ id: string; text: string }>;
  /** `true` when R1's ledger was used; `false` when `ignore_seen` was set. */
  ledger_applied: boolean;
}
