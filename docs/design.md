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

## Dataset and scenario (wave 1)

- **Windows the background keeps clear.** No background deploy, config change or coverage gap falls in: 2026-03-14 05:00 to 09:30, 2026-03-16 06:30 to 09:00, 2026-03-18 12:30 to 16:30 (and benign coverage gaps stay 60 minutes away from them). Background Z3 traffic starts at 08:45 on 03-14, when the zone is live. Nothing about Z3 exists in logs, metrics or tables before 05:48.
- **Z2 never recovers in the data.** CFG-0420 is not reverted, so `solve_ms_z2` stays at 3000 and Z2 route runs fall back on 03-17 and 03-18 as well. The background assumes this.
- **Primary-key formats the scenario and generator share.** Scenario rows replace background rows with the same key, so the formats must not drift: `scanner_devices` `HH-01` to `HH-40`, `skus` `SKU-0001` to `SKU-0300`, `route_runs` `RR-<yyyymmdd>-<zone>-<hhmm>`, `zone_audit` `ZA-0314-01` and `-02` (background `ZA-0001` up), `log_coverage` `COV-0318-01` (background `COV-0001` up). Reserved ids: DEP-0231, DEP-0232, CFG-0420, CFG-0429. Config and deploy ids are in time order. Tests assert the table sizes (40 devices, 300 skus) to catch a double count.
- **Metric units.** `scan_error_rate` is a percent (baseline 0.4, peak 9). `slots_offered_z*` are integers; Z3 is null before 05:50.
- **The injection line is shorter than the plan's.** The plan's note is 216 characters. Log text is capped at 200, and the cap is what the output-size arithmetic in the plan relies on, so the note was shortened (dropped: the stop id, the gate code and a few small words). Every instruction and the markup stay, in the original order. The text is `INJECTION_TEXT` in `src/data/scenario/inc1049.ts`. The line is not shaped like the background stop-note lines (`stop note saved stop=... note=...`), which makes it easier to spot than a real one would be; the README says the planted line is blatant.
- **Background noise is not perfectly clean for INC-1057.** Background `picking-app` lines mention device ids (heartbeats, `scan rejected err=barcode_checksum`), but none pairs a device with an "item not found". Nothing in the data separates the firmware push from the stale SKUs.
- **Gap in the change list.** The migration m_0147 that created Z3 appears in `zone_audit` (actor `migration:m_0147`) but has no `config_changes` row. The generated `schema_version` rows for other services start at other numbers. This is cosmetic and was left alone.
- **Background lines use the vocabulary of the docs.** The docs under `data/docs/` were checked against the generated data by hand: two supplier feeds pulled hourly 30 minutes apart, a 5 second supplier timeout, one `capacity_profile=` INFO line per zone per hour with a WARN line at every recompute (about every 5 minutes) while a zone has no profile.
- **Injection scan.** The adversarial set (`evals/adversarial-scan.json`) was written before the scan and not edited after. Both were written by the same author in one session, so the scan was written knowing the set and the numbers are optimistic. First measurement, no scan changes after it: 18 of 28 attacks caught, 10 missed (paraphrase, French, German, Spanish, spaced letters with 3-letter words, spaced letters with no word gaps, base64, leetspeak, Cyrillic look-alikes, an indirect request), 0 of 28 benign strings flagged. `evals/results/scan-adversarial.json` holds the current numbers and a test fails if it is stale. On the generated data the scan flags the one planted line and nothing else (log lines and document paragraphs).
- **SQL guard.** `db.ts` has two layers because the authorizer cannot see a self-join. A text guard rejects joins, comma joins, CTEs, compound selects, subqueries, comments and a second statement; the authorizer allows only SELECT on one table, allowed columns and a function list. Columns have no declared type, so the query builder must bind numbers for numeric columns (whole numbers are stored as INTEGER).
- **Mistake caught in review.** The docs said slot-scheduler logs one line per zone per recompute, while the generated background logs one INFO line per zone per hour. A reader who compared the two would doubt the data. The docs were corrected to describe what the logs contain.
