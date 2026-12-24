---
kind: release_note
title: Release notes: inventory-sync 4.2.0
---
# inventory-sync 4.2.0 (2026-03-14)

The batch size for supplier requests rises from 200 to 500 SKUs. There are fewer round trips and each request takes longer. Expect the first full sync after the upgrade to be slower than usual, and inventory_p95_ms to rise for roughly the first half hour.

The supplier timeout is 5 seconds per request, with two retries. A timeout is logged at WARN as upstream timeout feed=supplier-a (or supplier-b). SKUs in a request that timed out keep their old values and are retried on the next run.

sync_state has two values, synced and stale. A SKU turns stale when it has missed the sync window. Stale SKUs are listed in the skus table and are not removed.

No schema change. Rolling back to 4.1.x restores the old batch size.
