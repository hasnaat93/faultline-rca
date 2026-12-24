---
kind: postmortem
title: Postmortem: route sheets in postcode order, 2026-01-12
---
# Route sheets in postcode order, 2026-01-12

On 2026-01-12 the morning route sheets for Z1 and Z4 listed stops in postcode order. The sheets were valid, but drivers drove longer routes than planned. A driver noticed at 07:50, and the sheets were rebuilt at 09:10.

Cause: the order export that route-planner reads was changed on 2026-01-11, and the stop coordinates column was renamed. route-planner found no coordinates, could not solve, and fell back to by_postcode order. route_runs showed solver_status fallback with a solve time near zero.

The solver timeout was not involved. solver_timeout_ms was at its usual 30000 ms, and the fallback happened within a few milliseconds of the start of each run.

Fix: the export column name was restored. route-planner now logs an ERROR line when any stop has no coordinates. The duty manager rebuilt the runs once on-call had approved it.

Lesson: a fallback that works silently is hard to notice. After a complaint about stop order, filter route_runs on solver_status fallback and look at the solve time first.
