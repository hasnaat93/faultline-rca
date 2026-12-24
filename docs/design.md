# Design notes

Decisions, trade-offs and mistakes. The full design is in [plan.md](plan.md); this file records what building it taught. Entries are added as they happen.

## Foundation checks (before any feature code)

Checked on the build machine with Node 24.15, Next 16.5.3, `@modelcontextprotocol/server` and `client` 2.6.0.

- `node:sqlite` works inside a Next route handler under `next build` and `next start`. It was not tested on Vercel's runtime. If that fails after deploy, only `src/data/db.ts` changes.
- A JSON file imported statically from a route is inlined into a server chunk by Turbopack. It does not appear in the route's `.nft.json` file list. The build trace test therefore looks for a marker string in the server chunks as well as in the trace lists.
- A real HTTP POST to an MCP route inside Next works with the installed client (`StreamableHTTPClientTransport`), including `tools/list`, `tools/call` and an invalid-input call that returns `isError`.
- The SDK's default handler answers the 2025-era protocol (which the 2.6.0 client speaks) with `text/event-stream`, even for a single request and response. The plan asks for JSON only. A hand-wired handler gives `application/json`: `createMcpHandler(factory, { legacy: 'reject', responseMode: 'json' })` for 2026-era requests, and a `WebStandardStreamableHTTPServerTransport` with `sessionIdGenerator: undefined` and `enableJsonResponse: true` for requests that `isLegacyRequest` reports as legacy. GET and DELETE are answered with 405 before either leg.
- `claude` accepts `--system-prompt-file` (a missing file is reported as such). Whether a prompt loaded that way behaves like `--system-prompt` is settled by the driver's first real call.
- TypeScript 7 is the `latest` tag on npm but this repo pins 6.0.3: Next and the MCP SDK are written against the TypeScript 6 API, and the SDK README asks for `"types": ["node"]` under TS 6.

## Layers that keep the agent away from the tools

The plan says no module under `src/agent/` imports `src/tools/`. The loop still needs tool names, schemas, descriptions, role allowlists, the allow or deny decision and the ledger rule. Those live in `src/contract/` (the model-facing layer). `src/tools/` holds only the handlers, the query builder, the injection scan, the output cap, input-level policy and `executeTool`. The agent reaches evidence only through the MCP client in `src/mcp/client.ts`.

## What "drop an evidence id" means

`src/data/drop.ts` is the one definition used by the replay API and its tests: logs, deploys, config changes and documents disappear, a row disappears from its table, and a metric point becomes null.
