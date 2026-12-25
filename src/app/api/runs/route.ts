import { RECORDINGS } from '@rec';
import { RUN_IDS } from '@/agent/recording';
import type { RunsResponse } from '@/app/api-types';
import { internalError, json, methodNotAllowed } from '../_lib/http';

export const runtime = 'nodejs';
export const maxDuration = 10;
export const dynamic = 'force-dynamic';

/** The committed recordings, in run order. An empty list when there are none. */
export function GET(): Response {
  try {
    const runs: RunsResponse['runs'] = [];
    for (const id of RUN_IDS) {
      const rec = RECORDINGS[id];
      if (!rec) continue;
      runs.push({
        run_id: id,
        incident_id: rec.incident.id,
        title: rec.incident.title,
        reporter_message: rec.incident.reporter_message,
        label: rec.meta.label,
        meta: rec.meta,
        state: rec.state,
      });
    }
    return json({ runs } satisfies RunsResponse);
  } catch {
    return internalError();
  }
}

export const POST = methodNotAllowed('GET');
export const PUT = methodNotAllowed('GET');
export const PATCH = methodNotAllowed('GET');
export const DELETE = methodNotAllowed('GET');
