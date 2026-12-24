import { notImplemented } from '../util/stable';
import type { Store } from '../data/store';

/**
 * `buildServer(store)` registers the nine evidence tools with the SAME Zod schemas as the
 * registry, each with `annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }`.
 * Tool calls go through `executeTool` (policy again, schema, caps). Read the installed
 * `@modelcontextprotocol/server` README and types first: this is the v2 line.
 */
export function buildServer(_store: Store): unknown {
  return notImplemented('buildServer');
}
