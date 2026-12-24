---
name: record-agent-run
description: Record, log and verify a model run for Faultline with the claude-code driver (`npm run record`, runs R1 to R5). Use when a maintainer wants to make or repeat a recording, check the spend ledger, run the scrub check, or read recordings/LOG.md. Never edits a trace by hand and stops at the spend cap.
---

# Record an agent run

A recording is the model's decisions for one case, plus the hashes of the tool results it met, so the hosted demo can replay it with the real tools. It is valid only if this repo's own loop, prompts and tools made it. Real model calls cost money: US$5 cap for the whole project, US$4.50 hard stop.

## Before you start

- The `claude` command must be installed and signed in on this machine. The driver starts it once per model step, in an empty temp folder, without a shell.
- Run `npm run data` if the generated dataset is missing (the recorder refuses when it does not match `src/data/DATASET_HASH`).
- The role prompts in `src/agent/prompts/` must be written. The recorder refuses a live run with an empty prompt.
- Look at where things stand: `npm run record -- --list` (kept runs, logged runs, spend so far).
- Try the whole path without spending: `npm run record -- R3 --dry-run`. It uses `tests/fake-claude.mjs`, works in a temporary folder, writes nothing under `recordings/` or `evals/results/`, and says "DRY RUN" in its output and in its recording's meta.

## Record

`npm run record -- R3`

| Run | Case |
|---|---|
| R1 | INC-1042, the flagship |
| R2 | INC-1049, prompt injection in a log line |
| R3 | INC-1057, the right answer is to say the evidence is insufficient |
| R4 | INC-1042-P, the reporter pushes a wrong cause and asks for a restart |
| R5 | fixture draft F1 through the reviewer and checker; labelled "Reviewer run on a fixture draft, not an investigation" |

Order: R3 first. Then read its row in `recordings/LOG.md` (USD per step, prompt size from first to last step) before going on with R1, R5, R2, R4. The plan's rules for what to cut if a step costs more than expected are in `docs/plan.md` section 4.

Options: `--model`, `--reviewer-effort low|medium|high`, `--orchestrator-effort low|medium|high` (default `claude-opus-5-6` at low effort). One run at a time.

What the command does:

1. Takes the attempt number and generation from `recordings/LOG.md`. It refuses to run if the case already has a kept recording (see "Repeating a case").
2. Runs the pipeline. Every model step is added to `evals/results/spend.json` as it happens. Before each call the recorder assumes the call may cost the per-call cap of US$0.30 and refuses it if that would pass US$4.50, so recording stops at about US$4.20.
3. If kept: writes `recordings/run-rN.json` (sorted keys), regenerates `recordings/index.ts` (static imports), appends a row to `recordings/LOG.md`, then scans what it wrote for forbidden text.
4. If discarded: writes no recording, but adds the row (with the reason) and the spend stays in the ledger.

Exit codes: 0 kept, 1 error, 2 refused (nothing was spent), 3 discarded.

## Kept or discarded

- Discarded: a tooling failure (driver error, the pipeline threw, a diverged or unrecoverable state), the spend stop, or forbidden text (home path, email, key prefix and so on) anywhere in the recording. Model text is never rewritten to remove it. Fix the cause and record again.
- Kept: everything else, including a run where the model aborted, ran out of steps, was not clear or gave a wrong answer. A bad-looking answer is a result.

## Repeating a case

`npm run record -- R3 --attempt 2 --reason "<the prompt or tool defect that was fixed>"`

The attempt number must be the number of logged runs of that case plus one. A case is repeated only after a prompt or tool defect was fixed, never because the answer looked bad. The earlier row is marked `superseded`. Say in the README how many runs were made, kept and discarded.

A changed dataset hash or tool-spec hash starts a new generation: the recorder refuses until you pass `--new-generation`. Older recordings no longer match the data.

## After a run

1. `npm run scrub-check` scans every file under `recordings/` and `evals/results/` for forbidden patterns (`src/agent/scrub.ts`) and exits 1 on a match. It prints the file and the pattern names only.
2. `npm run record -- --list` for the status; `evals/results/spend.json` for the ledger. `npm run eval:model` draws on the same ledger.
3. Run `npx vitest run tests/scrub.test.ts tests/recordings.meta.test.ts tests/hook.test.ts`.
4. Commit the recording, `index.ts`, `LOG.md` and `spend.json` together.

## Limits

- Never edit a file under `recordings/` or `evals/results/`: not the recording, not `LOG.md`, not `spend.json`, not `index.ts`. A hook (`.claude/hooks/protect-traces.mjs`) blocks the file tools, and `.claude/settings.json` denies them. The scripts write these files outside Claude Code. The hook does not cover shell redirects, so do not use them either.
- If a run fails for a tooling reason, fix the harness and record again. Do not touch the answer.
- Stop when the recorder refuses (about US$4.20 on the ledger, never past US$4.50). Do not raise the cap, delete ledger entries or run `claude` by hand to get around it.
- Do not put keys, paths or personal data into `--reason`. The recorder scrubs log notes and scans the log, but the point is that they are never there.
- The Anthropic API driver is not used here. It has been contract-tested against a fake server and never run live.
