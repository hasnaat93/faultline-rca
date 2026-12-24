# Discovery brief: incident investigation at Northfield Fresh

Northfield Fresh is an invented online grocer. Everything here is synthetic: the company, its services, its logs and its incidents. This brief is written the way a discovery document for a real client would be, so the scope and the limits are clear before any code.

## Who is affected

| Person | What they need |
|---|---|
| On-call engineer (primary user) | A cause they can defend within an hour of being paged. |
| Incident commander | One honest status line, and a list of what is not known. |
| Depot duty manager (not technical) | A plain summary and next steps, and the right to approve any fix. |

## The problem

Northfield Fresh runs six services across three dark stores and four delivery zones. When something breaks, the on-call engineer searches a log viewer, checks the deploy channel, asks in chat and reads a runbook. The postmortem is written later from memory.

Three things go wrong:

1. The first plausible correlation gets blamed. A slow supplier feed and a busy deploy window look guilty because they are loud.
2. State changes before anyone looks. A row that caused the fault may have been fixed by the time it is queried, so the current table shows nothing wrong.
3. Postmortems say "the logs show" without an id, so nobody can check the claim afterwards.

Some failures also never page. The slot API can return 200 with zero slots, so the error rate stays flat.

## What is being built

A read-only investigator. One agent plans and queries evidence tools. A second agent, in a fresh context, tries to knock down its draft. A deterministic checker then verifies that every cited evidence id exists, was seen by the first agent in this run, and contains the quoted text. It removes or downgrades what fails.

Every sentence of the result links to the evidence behind it. The hosted demo replays recorded model decisions against live tools and has no model behind it.

## What is delegated and what is not

| Delegated to the agent | Kept with a human |
|---|---|
| Searching logs, metrics, changes, rows and runbooks | Deciding the cause is accepted |
| Drafting the timeline and the claims | Any restart, rollback or config change |
| Trying to falsify its own hypotheses | Approving next steps |
| Marking each claim confirmed, likely or unverified | Telling customers or the business |

The tools cannot change anything. A next step that needs action is written as a next step and marked "needs human approval".

## Baseline

No baseline exists and none is invented. Time to a defended cause is not measured at the invented company. A real pilot would use a stopwatch protocol:

1. For each incident, record the page time and the time the on-call engineer first writes a cause they would sign.
2. Record whether the cause survived the postmortem.
3. Do this for a few incidents before the tool is switched on, then alongside it in shadow mode.

## Success measures

Regression tests (the author wrote both sides, so they only catch future breakage):

- The checker catches every planted citation fault.
- The injection scan flags the planted line and no other generated line.
- Replay of each recording has zero divergence on the unmodified data.

Reported numbers (can come out badly, printed with failures):

- False negatives and false positives of the injection scan on an adversarial set.
- How many claims the checker downgraded or removed in each real recording.
- Per-case pass or fail of the model evals, one run each, no rates.
- Cost per step, steps per run and spend per recording.

## Non-goals

No remediation tools of any kind. No real log ingestion, login, history or vector database. No free-form SQL. No live model on the hosted site. No claim about use in production.
