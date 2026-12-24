---
kind: postmortem
title: Postmortem: slow supplier feed, 2025-11-19
---
# Slow supplier feed, 2025-11-19

On 2025-11-19, between 09:40 and 12:55 UTC, inventory-sync ran slowly because supplier-a answered requests in 4 to 9 seconds instead of under 1 second. Stock levels in the shop lagged behind the shelves for about three hours.

<!-- key: inc1042.disconfirmPostmortem -->
Slow inventory-sync affected stock accuracy shown to customers but not the number of delivery slots offered. Slots offered stayed at their normal level in every zone for the whole incident, and the storefront took orders as usual.

Impact: 37 orders had at least one item substituted or removed at picking because the shop had shown it as in stock. Pickers reported the mismatches from 10:30.

Cause: supplier-a brought in a rate limit on 2025-11-18. inventory-sync retried at once, which kept its queue full and made each request wait behind the last. Timeouts were logged at WARN with feed=supplier-a from 09:42.

Fix: retries now back off, 1 second and then 4 seconds. A queue depth above 200 for 30 minutes now sends a chat alert to the Supply team. The first two hours were spent looking at the storefront, which was healthy. The picking team reported the mismatches within an hour, which is what ended the search.

Lesson: the shop keeps taking orders when stock data is stale, so stale stock never pages. Support and pickers notice first.
