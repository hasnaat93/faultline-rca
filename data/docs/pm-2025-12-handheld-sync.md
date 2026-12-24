---
kind: postmortem
title: Postmortem: handhelds out of sync at D1, 2025-12-09
---
# Handhelds out of sync at D1, 2025-12-09

On 2025-12-09, from 14:10 to 15:25 UTC, 11 handhelds at depot D1 could not reach picking-app. Scans were kept on the device and sent later. Pickers worked from paper lists for about an hour, and orders left D1 up to 40 minutes late.

Cause: the depot network team moved the D1 Wi-Fi access points to a new channel at 14:05. Handhelds on older firmware kept scanning the old channel and did not reconnect until they were restarted.

Detection: pickers called the duty manager at 14:25. picking-app showed no errors, because the requests never arrived. The first sign in the central logs was a drop in scan lines from D1, not an error line.

Fix: the channel was pinned, and the handhelds were restarted in batches of five. A later firmware release fixes the reconnect problem and was pushed to all depots the following week.

Lesson: network changes at a depot are now entered in the change list. A quiet picking-app does not mean that the handhelds are healthy.
