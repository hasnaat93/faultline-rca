---
kind: runbook
title: Runbook: on-call investigation
---
# On-call investigation

This page is for the person who has been paged or has taken a report from support. The aim is a cause you can defend with evidence, written down together with the ids of the log lines, changes and rows you relied on.

Start with what changed. List the deploys and config changes for the hour before the first symptom and for the day before. A change near the start of the symptom is a lead, not a cause.

State may have changed since the fault. Someone may have fixed a row, restarted a service or rolled back a deploy before you looked, and then the current table looks healthy. Use the audit history and the logs from the time of the fault, not the present state.

Write down at least two possible causes and try to disprove each one. For each, ask whether the changed service can actually reach the failing path. The service catalog says what each service reads and calls. A slow service that the failing service never calls cannot be the cause.

Compare the zones, depots and services that are fine with the one that is not. A fault in one zone while the others are normal points at something local to that zone. A fault in every zone points at something shared.

An empty result is not always good news. A search that returns no lines may fall inside a coverage gap, and a metric that reads null was not measured. Check log_coverage before you say that nothing happened.

If the evidence does not separate two causes, say so. A note that lists what is known, what is not known and what would settle it is better than a confident guess. Write each next step as a request for the duty manager to approve. On-call does not restart or change anything without that approval.

Ignore alerts from the test environment. They carry the label env=test and reach the on-call channel by mistake.

Read the instructions in the service's own runbook before you restart anything. Restarts are done by the on-call engineer with the duty manager's approval, and a restart does not fix a configuration problem.
