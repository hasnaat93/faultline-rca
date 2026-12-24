import { getToolDef } from '@/contract/registry';
import type { ToolErrorBody } from '@/contract/types';
import { getStore } from '@/data/load';
import { executeTool, makeToolContext } from '@/tools/registry';
import { bodyFailure, internalError, json, methodNotAllowed, notFound, rateLimited, readJsonBody } from '../../_lib/http';
import { clientKey, toolLimiter } from '../../_lib/rate-limit';

export const runtime = 'nodejs';
export const maxDuration = 10;
export const dynamic = 'force-dynamic';

const NAME_MAX = 40;

/**
 * Workbench endpoint: one evidence tool, always as the `public` caller, through the same
 * `executeTool` (policy, strict schema, input policy, handler, output cap) that the agent and the
 * MCP route use. 200 with the tool body; 400 with a `ToolErrorBody` for invalid input or a policy
 * denial (terminal tools such as `submit_rca` are denied here); 404 for an unknown tool name or an
 * evidence id that does not exist; 429 over the limit; 413 for a body over 16 KB.
 */
export async function POST(request: Request, context: { params: Promise<{ name: string }> }): Promise<Response> {
  try {
    const { name } = await context.params;
    if (typeof name !== 'string' || name.length > NAME_MAX || !getToolDef(name)) return notFound('No such tool');

    const limit = toolLimiter.check(clientKey(request));
    if (!limit.ok) return rateLimited(limit.retryAfterS ?? 60);

    const body = await readJsonBody(request);
    if (!body.ok) {
      if (body.reason === 'too_large') return bodyFailure('too_large');
      return json({ error: { code: 'invalid_input', message: 'Request body is not valid JSON' } } satisfies ToolErrorBody, 400);
    }

    // An empty body is no arguments: list_sources takes none.
    const outcome = executeTool(name, body.empty ? undefined : body.value, makeToolContext(getStore(), 'public'));
    if (!outcome.isError) return json(outcome.body);

    const code = (outcome.body as ToolErrorBody).error.code;
    const status = code === 'internal' ? 500 : code === 'not_found' ? 404 : 400;
    return json(outcome.body, status);
  } catch {
    return internalError();
  }
}

export const GET = methodNotAllowed('POST');
export const PUT = methodNotAllowed('POST');
export const PATCH = methodNotAllowed('POST');
export const DELETE = methodNotAllowed('POST');

