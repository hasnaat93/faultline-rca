import { json, methodNotAllowed } from '../_lib/http';

export const runtime = 'nodejs';
export const maxDuration = 10;
export const dynamic = 'force-dynamic';

/** Liveness only: no data, no store. */
export function GET(): Response {
  return json({ ok: true });
}

export const POST = methodNotAllowed('GET');
export const PUT = methodNotAllowed('GET');
export const PATCH = methodNotAllowed('GET');
export const DELETE = methodNotAllowed('GET');
