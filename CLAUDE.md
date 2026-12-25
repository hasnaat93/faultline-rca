# Faultline

Incident investigation agent over synthetic data for an invented grocer (Northfield Fresh). An orchestrator queries read-only evidence tools over MCP, an independent reviewer tries to knock its draft down, and a deterministic checker verifies every citation. Portfolio project by Hasnat Ahmed. All data is synthetic. Design: `docs/design.md`; acceptance criteria: `docs/acceptance.md`; pilot plan: `docs/rollout.md`.

## Commands

- `npm run data` writes the generated dataset (`src/data/generated/`, gitignored). `dev`, `build`, `test` and `typecheck` run it first.
- `npm test` runs Vitest. `npm run typecheck` runs `tsc --noEmit`.
- `npm run eval:det` runs the deterministic evals (no model). `npm run eval:model` scores model runs locally.
- `npm run record` records a model run with the `claude-code` driver. `npm run smoke` is the browser smoke test (Chrome through playwright-core).
- `npm run make-check-presets` rewrites `src/app/check/presets.generated.ts` from fixture F1 and the dataset (run it after `npm run data` if the dataset changes; a test fails when the file is stale). `npm run smoke -- --shots <folder>` also saves screenshots.
- `npm run scrub-check` scans `recordings/` and `evals/results/` for personal data. `npm run readme-numbers` checks the numbers in the README against commands. `.mcp.json` starts the evidence MCP server over stdio for Claude Code (run `npm run data` first).
- `npm run record` stops at about US$4.20 on the spend ledger (it assumes each call costs the US$0.30 cap), so the total can never pass US$4.50.
- Installs, builds, the smoke test and the full test suite are memory-hungry: run them one at a time on a small machine.

## Rules

1. The repo owns the agent loop. A driver only decides the next step; tools, validators and policy run in this repo.
2. Recorded traces under `recordings/` and `evals/results/` are never edited by hand in their model text and numbers. (Two early spend entries and some wording in `recordings/LOG.md` were fixed by hand; see the README cost section.) `.claude/settings.json` and a hook block the file-editing tools from touching them (shell commands are not covered). Record again instead, and say how many runs were made.
3. Public tools are read-only. There is no write tool, and the hosted site has no model and no key.

Layout: `src/contract/` is what the agent may import about tools; `src/tools/` has the handlers and is never imported from `src/agent/`.

Other conventions: plain `<` comparison for sorting (never `localeCompare`), so hashes match on every platform. Imports use `@/` for `src/`. Next.js here is 16.5, which differs from older versions: read `node_modules/next/dist/docs/` before changing Next code.
