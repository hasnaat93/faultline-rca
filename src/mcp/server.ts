import { McpServer, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { EVIDENCE_TOOLS } from '../contract/registry';
import type { Caller } from '../contract/types';
import type { Store } from '../data/store';
import { executeTool, makeToolContext } from '../tools/registry';

export const MCP_SERVER_NAME = 'faultline-evidence';
export const MCP_SERVER_VERSION = '0.1.0';

/**
 * The registry's Zod schema, as the SDK's Standard Schema, with validation turned into a pass
 * through. `tools/list` still serves the JSON Schema of the very same Zod schema, but the SDK does
 * not reject input before `executeTool` sees it. `executeTool` does the strict parse itself, after
 * the role check, so an invalid call gets the same field-level error body here as in the loop and
 * on `/api/tool`, instead of a second, differently worded SDK message.
 */
function servedSchema(schema: StandardSchemaWithJSON): StandardSchemaWithJSON {
  return { '~standard': { ...schema['~standard'], validate: (value: unknown) => ({ value }) } } as StandardSchemaWithJSON;
}

/**
 * The MCP server: exactly the nine evidence tools of `src/contract/registry.ts`, with the SAME
 * names, descriptions and Zod schemas the model sees, each marked read-only. Every call runs
 * through `executeTool` (role guard, strict schema, input policy, handler, output cap), so a
 * second policy check happens here whatever the transport. Tool errors come back as
 * `isError: true` with the JSON error body (`{ error: { code, message, field? } }`) as text.
 *
 * `caller` decides which role allowlist applies. The public route always builds `public`; the
 * in-process orchestrator and reviewer clients build their own role (see `handler.ts`).
 * Terminal tools (`submit_rca`, `submit_review`) are never registered: the loop runs them itself.
 */
export function buildServer(store: Store, caller: Caller = 'public'): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, { capabilities: { tools: {} } });
  // One context per server instance: it carries the cached injection-scan taint set.
  const ctx = makeToolContext(store, caller);
  for (const def of EVIDENCE_TOOLS) {
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: servedSchema(def.schema as unknown as StandardSchemaWithJSON),
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      (args: unknown) => {
        const out = executeTool(def.name, args, ctx);
        return out.isError
          ? { content: [{ type: 'text' as const, text: out.text }], isError: true }
          : { content: [{ type: 'text' as const, text: out.text }] };
      },
    );
  }
  return server;
}
