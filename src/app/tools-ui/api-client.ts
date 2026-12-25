import type { CheckRequest, CheckResponse } from '@/app/api-types';
import type { PipelineResult } from '@/agent/types';

/**
 * Browser side of the hosted API. Every call ends in one `ApiOutcome`, so the screens handle
 * success, a 429, an error body and a network failure in one place. `ApiError` and `ToolErrorBody`
 * share the `{ error: { code, message } }` shape; only a tool error carries `field`.
 */
export type ApiOutcome<T> =
  | { kind: 'ok'; body: T }
  | { kind: 'rate_limited'; retryAfterS: number }
  | { kind: 'error'; status: number; code: string; message: string; field?: string }
  | { kind: 'network' };

const DEFAULT_RETRY_S = 60;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Pure: turns a status, the `Retry-After` header and the parsed body into an outcome. */
export function classifyResponse<T>(status: number, retryAfterHeader: string | null, body: unknown): ApiOutcome<T> {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (status === 429) {
    const fromBody = error && typeof error.retry_after_s === 'number' ? error.retry_after_s : undefined;
    const fromHeader = retryAfterHeader !== null && /^\d+$/.test(retryAfterHeader) ? Number(retryAfterHeader) : undefined;
    return { kind: 'rate_limited', retryAfterS: fromBody ?? fromHeader ?? DEFAULT_RETRY_S };
  }
  if (status >= 200 && status < 300 && body !== undefined) return { kind: 'ok', body: body as T };
  if (error) {
    const out: ApiOutcome<T> = {
      kind: 'error',
      status,
      code: typeof error.code === 'string' ? error.code : 'internal',
      message: typeof error.message === 'string' ? error.message : 'Request failed',
    };
    if (typeof error.field === 'string') out.field = error.field;
    return out;
  }
  return { kind: 'error', status, code: 'internal', message: 'Request failed' };
}

async function send<T>(url: string, init: RequestInit): Promise<ApiOutcome<T>> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    return { kind: 'network' };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return classifyResponse<T>(response.status, response.headers.get('retry-after'), body);
}

function postJson(body: unknown, signal?: AbortSignal): RequestInit {
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
  if (signal) init.signal = signal;
  return init;
}

/** Runs one evidence tool through the hosted workbench endpoint (no model). */
export function callTool(name: string, args: unknown, signal?: AbortSignal): Promise<ApiOutcome<Record<string, unknown>>> {
  return send(`/api/tool/${encodeURIComponent(name)}`, postJson(args, signal));
}

/** The real checker on one claim, against the recorded R1 ledger held on the server. */
export function postCheck(request: CheckRequest, signal?: AbortSignal): Promise<ApiOutcome<CheckResponse>> {
  return send('/api/check', postJson(request, signal));
}

/** The R1 replay, used only to prefill the claim tester. */
export function getReplay(run: string, signal?: AbortSignal): Promise<ApiOutcome<PipelineResult>> {
  const init: RequestInit = {};
  if (signal) init.signal = signal;
  return send(`/api/replay?run=${encodeURIComponent(run)}`, init);
}

/** "Try again in 12 seconds." */
export function retryText(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 90) return `Try again in ${s} second${s === 1 ? '' : 's'}.`;
  const m = Math.ceil(s / 60);
  return `Try again in ${m} minutes.`;
}
