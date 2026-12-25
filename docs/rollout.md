# Rollout plan: a pilot at Northfield Fresh

Northfield Fresh is an invented company, and everything in this repo runs on synthetic data. This is the plan I would propose for a real pilot of the same kind of tool. Nothing described here has been done. Faultline has not been used in production, on real incidents or by anyone on a real on-call rota. The thresholds below are proposals to be agreed with the client, not results.

## Principle

Read-only, in shadow mode, beside a human. The tool investigates while the on-call engineer works as usual. Its output is not shown to the engineer until they have written down their own cause. It cannot restart, roll back or change anything, and the pilot adds no such tool.

## Pilot shape

- A few incidents, say five to eight, on one on-call rota. The number is a guess: enough to see failure modes, too few for any rate.
- Before the tool is switched on, collect the same measures by hand for a few incidents. The brief says no baseline exists, and none is invented here.
- Evidence comes from read-only copies or exports of the logs, metrics, change lists and runbooks, never from live systems. Someone must first decide what the tools may read and which fields stay out, as `drivers.full_name` and `drivers.contact_ref` do in this repo.
- Each run uses a model driver locally on a controlled machine, with a spend limit per incident. The `anthropic` driver has been contract-tested against a fake server only and never run against the live API.

## What to log for each incident

Time, using the stopwatch protocol in [brief.md](brief.md):

1. The page time, and the time the on-call engineer first writes a cause they would sign.
2. Whether that cause survived the postmortem.

From the tool, per run (the pipeline result already has these):

- Outcome (`root_cause_found` or `insufficient_evidence`), and the run state (completed or which limit aborted it).
- Checker counts: claims kept, downgraded and removed, and which rules fired.
- Reviewer verdict, each objection with its type, and whether it was addressed or unaddressed.
- Draft against final: which labels changed and which claims were removed.
- Steps, tool calls, input and output tokens, cost, wall time.

From people, after the postmortem:

- Whether the tool's primary cause matched the one the postmortem accepted. If not, whether the tool's claims carried real quotes anyway.
- Claims the engineer removed or downgraded when they reviewed the output, and why.
- Objections the engineer raised against the tool, in their own words.
- Anything the tool missed that the engineer found, and the reverse.

## Success and stop conditions (proposals)

Continue to a larger pilot only if, over the shadow incidents:

- Every claim labelled `confirmed` or `likely` that a postmortem later rejected is explained: why the checker and reviewer did not catch it, and what would.
- The cause the tool gave matched the postmortem in most incidents, or the mismatches show a fixable pattern. "Most" has to be agreed in advance with the client.
- Engineers report that checking the cited quotes took less effort than finding the evidence themselves. This is a judgement from people, to be recorded as such.
- Cost per incident stays inside the limit set before the pilot.

Stop the pilot, and say so in writing, if any of these happens:

- The tool names a wrong cause with real quotes and neither the reviewer nor the checker objects, and the engineer would have acted on it. The checker passes such a draft by design (see [design.md](design.md)), so one case is enough to take seriously.
- Text in logs or documents steers the tool into a wrong statement, whether or not the injection scan flagged it.
- A tool result shows a field that policy says must not leave the store.
- Spend passes the limit.
- The engineers stop reading the output, or start trusting a label without opening the evidence.

## Risks

| Risk | What reduces it | What does not |
|---|---|---|
| A wrong cause backed by real quotes | The reviewer, the "quote found" wording, a human who approves every cause | The checker, which only proves a quote exists in an item the orchestrator saw |
| Injection through logs or documents | Results marked untrusted, a pattern scan, flagged items counting as zero support, no write tools | Paraphrase, other languages and encodings, which the scan misses (its measured misses are in `evals/results/scan-adversarial.json`) |
| Stale state: a table now shows the fixed row | The prompt says to use change lists and audit tables for history | A model that skips that step |
| Cost growth: the `claude-code` driver re-sends the whole transcript every step | Step limits, a per-call budget cap, a ledger with a hard stop | A real incident with far more evidence than the synthetic data holds |
| The reviewer shares the author's blind spots: same model, same tools, same prompt author | A fresh context and its own ledger | A different model or a human reviewer, neither of which is built |
| Over-trust of confident output | Labels shown with shapes and text, and the evidence one click away | Habit, over weeks |
| A reporter's guess or request for action taken as an instruction | The prompt treats both as data; no tool can act | Nothing is known about a real reporter's wording |

## What must be true before any wider use

- A real baseline: time to a signed cause, and survival rate through postmortem, measured on real incidents before the tool is on. Without it, no improvement can be claimed.
- A model evaluation on real incident history, with answer keys written by people who were not shaping the prompts. The evaluation in this repo is a handful of single runs on synthetic cases, and says nothing about real systems.
- A decision on the injection risk from real log content, which will not look like one planted line.
- A decision on data handling: what leaves the company boundary when a model reads evidence, and who approved it.
- A check on the evidence tools against the real log and metrics stores: limits, latency and what they do when the data is huge. The tools here read a small in-memory synthetic dataset.
- An owner for the prompts, tool descriptions and checker rules, because a change to any of them changes the behaviour.

## What this plan does not cover

Remediation, paging integration, customer communication, multi-team rollout, access control, retention of traces, and any claim about savings. None of those has been designed, built or tested.
