---
kind: runbook
title: Runbook: inventory sync
---
# Inventory sync

Inventory-sync pulls stock levels from two supplier feeds, supplier-a and supplier-b, and writes them to the skus table. Each SKU has a sync_state (synced or stale), a stock_level and a last_synced_at. Each feed is pulled once an hour, with the two feeds 30 minutes apart, and smaller updates run in between.

A slow feed shows up as a rising inventory_p95_ms and a growing inventory_queue_depth. The log lines say upstream timeout and name the feed. Either feed can time out now and then on a normal day. While the feed is slow, stock levels in the shop lag behind the shelves. Customers can order items that have just sold out, and pickers meet more substitutions.

A slow feed is first of all a stock accuracy problem. The shop keeps taking orders, so nothing pages. Pickers and support notice it before the monitoring does. To see the size of it, count SKUs in the skus table with sync_state stale.

Ignore the warning if the queue is under 50. inventory_queue_depth below 50 clears by itself within about ten minutes. Raise it with the Supply team only if the depth stays above 200 for 30 minutes.

When you read the stale list, ignore entries older than 24 hours. Those are discontinued products that the supplier no longer lists, and they are cleaned up on Sundays. A burst of many SKUs going stale at about the same minute is different. It means a sync run did not finish, so note the last_synced_at time.

Restarting inventory-sync is safe at any time. It resumes from the last finished batch. A restart does not repair stock levels that are already stale; the next full sync does.
