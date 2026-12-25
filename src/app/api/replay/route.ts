import { RECORDINGS } from '@rec';
import type { RunId } from '@/agent/recording';
import { replayRun } from '../_lib/replay-wiring';
import {
  REPLAY_CACHE_CONTROL,
  badRequest,
  bodyFailure,
  json,
  methodNotAllowed,
  notFound,
  rateLimited,
  readJsonBody,
  replayFailure,
} from '../_lib/http';
import { clientKey, replayGetLimiter, replayLimiter } from '../_lib/rate-limit';
import { ReplayBodySchema, describeIssues, isRunId } from '../_lib/validate';

export const runtime = 'nodejs';
export const maxDuration = 10;
export const dynamic = 'force-dynamic';

/** A run id that is in the committed list and has a recording, or the error response for it. */
function resolveRun(value: unknown): { run: RunId } | { response: Response } {
  if (typeof value !== 'string' || value === '') return { response: badRequest('run is required') };
  if (!isRunId(value) || !Object.hasOwn(RECORDINGS, value)) return { response: notFound('No such run') };
  return { run: value };
}

/**
 * Replay of one unmodified run: the recorded model decisions through the real loop, tools and
 * checker, computed on a CDN miss. Only `?run=` is accepted; any other parameter is a 400 so a
 * caller cannot add noise to the URL to get past the CDN cache. Only a 200 carries `Cache-Control`.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const params = new URL(request.url).searchParams;
    for (const key of params.keys()) if (key !== 'run') return badRequest('Only the run parameter is accepted');
    const runs = params.getAll('run');
    if (runs.length > 1) return badRequest('Give one run');
    const resolved = resolveRun(runs[0]);
    if ('response' in resolved) return resolved.response;

    const limit = replayGetLimiter.check(clientKey(request));
    if (!limit.ok) return rateLimited(limit.retryAfterS ?? 60);

    const result = await replayRun(resolved.run, { drop: [] });
    return json(result, 200, { 'cache-control': REPLAY_CACHE_CONTROL });
  } catch (e) {
    return replayFailure(e);
  }
}

/** Replay with evidence ids dropped (at most 10), computed per request and never cached. */
export async function POST(request: Request): Promise<Response> {
  try {
    const limit = replayLimiter.check(clientKey(request));
    if (!limit.ok) return rateLimited(limit.retryAfterS ?? 60);

    const body = await readJsonBody(request);
    if (!body.ok) return bodyFailure(body.reason);
    if (body.empty) return badRequest('Request body is required');
    const parsed = ReplayBodySchema.safeParse(body.value);
    if (!parsed.success) return badRequest(describeIssues(parsed.error));

    const resolved = resolveRun(parsed.data.run);
    if ('response' in resolved) return resolved.response;

    const result = await replayRun(resolved.run, { drop: [...new Set(parsed.data.drop ?? [])] });
    return json(result);
  } catch (e) {
    return replayFailure(e);
  }
}

export const PUT = methodNotAllowed('GET, POST');
export const PATCH = methodNotAllowed('GET, POST');
export const DELETE = methodNotAllowed('GET, POST');
