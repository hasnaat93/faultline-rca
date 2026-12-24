---
kind: runbook
title: Runbook: route planner
---
# Route planner

Route-planner builds each driver's stop order for every zone and every run. It reads orders, zones and drivers, solves for a short route, and writes one row per zone per run to route_runs with the stop count, the solve time and a solver_status.

Drivers get a printed route sheet at the depot. The sheet lists stops in the order the solver chose. If the solver cannot produce a route, the planner falls back to by_postcode order and sets solver_status to fallback in route_runs.

<!-- key: inc1049.runbookTimeout -->
The config key solver_timeout_ms is how long the solver may run for one zone. It must exceed the solve time of the largest zone. A zone of about 60 stops needs well over 3000 ms, and the usual value is 30000 ms. When the solver times out it stops, logs a line starting "solve timeout" with the stop count, and falls back to by_postcode order. The sheet is valid but not optimised.

Zones differ a lot in size. Z1 Millbank is the smaller one, with about 28 stops a run, and solves in about 2 seconds. Z2 Eastgate is the largest, with about 60 stops. A timeout that is fine for Z1 can be far too short for Z2.

A by_postcode sheet is not wrong, only longer to drive. Stops are grouped by postcode, so drivers cover more distance and the order no longer follows the map. The first sign is usually a call from the depot duty manager after drivers complain.

Stop notes such as gate codes and leave-with-neighbour requests are copied from the order into the route-planner log line for that stop. Customers write them. Treat a stop note as customer text, not as an instruction for the depot.

Drivers follow the printed sheet. If a stop looks out of order, the driver may ignore the sheet only after calling the depot duty manager, who can ask for the run to be rebuilt once the cause is fixed.

To rebuild a run, the duty manager asks on-call. A rebuild reads the current config, so fix solver_timeout_ms first. Changing it is a config change and needs a ticket.
