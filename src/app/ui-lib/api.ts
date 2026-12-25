import type { PipelineResult } from '@/agent/types';
import type { ApiError, RunsResponse } from '../api-types';

/** A failure the page can show: a short code and a generic message. Never a stack or a path. */
export class UiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
    readonly retryAfterS?: number,
  ) {
    super(message);
    this.name = 'UiError';
  }
}

function isApiError(v: unknown): v is ApiError {
  if (typeof v !== 'object' || v === null || !('error' in v)) return false;
  const e = (v as { error: unknown }).error;
  return typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string';
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new UiError('network', 'The request could not be sent.');
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new UiError('bad_response', 'The server sent something that is not JSON.', res.status);
  }
  if (!res.ok) {
    if (isApiError(body)) throw new UiError(body.error.code, body.error.message, res.status, body.error.retry_after_s);
    throw new UiError('http_' + String(res.status), 'The request failed.', res.status);
  }
  return body as T;
}

export function loadRuns(signal?: AbortSignal): Promise<RunsResponse> {
  return getJson<RunsResponse>('/api/runs', { signal });
}

const cache = new Map<string, PipelineResult>();

/**
 * One replay of an unmodified recording. The default GET is cacheable at the CDN, so a result is
 * also kept in memory per run (replays are limited per IP). `fresh` asks the server again, which
 * runs the real tools and checker once more; it is what the Replay button does.
 */
export async function loadReplay(run: string, opts: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<PipelineResult> {
  if (!opts.fresh) {
    const hit = cache.get(run);
    if (hit) return hit;
  }
  const result = await getJson<PipelineResult>(`/api/replay?run=${encodeURIComponent(run)}`, {
    signal: opts.signal,
    ...(opts.fresh ? { cache: 'no-cache' as const } : {}),
  });
  cache.set(run, result);
  return result;
}

/** Test hook: forget remembered replays. */
export function clearReplayCache(): void {
  cache.clear();
}
