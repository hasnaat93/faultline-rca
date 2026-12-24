import { getStore } from '@/data/load';
import { createHandler, methodNotAllowed, type McpFetchHandler } from '@/mcp/handler';

// Node runtime: the store uses `node:sqlite`. The route is stateless and answers JSON only, so no
// function is held open; ten seconds is far more than any tool call needs.
export const runtime = 'nodejs';
export const maxDuration = 10;

let handler: McpFetchHandler | undefined;

/** Public MCP endpoint: POST only, read-only evidence tools, always the `public` role. */
export async function POST(request: Request): Promise<Response> {
  handler ??= createHandler(getStore());
  return handler.fetch(request);
}

// GET and DELETE are the session operations of the 2025 transport. This route has no sessions.
export function GET(): Response {
  return methodNotAllowed();
}

export function DELETE(): Response {
  return methodNotAllowed();
}
