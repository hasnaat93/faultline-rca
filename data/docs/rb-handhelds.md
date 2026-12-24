---
kind: runbook
title: Runbook: handheld scanners
---
# Handheld scanners

Pickers use handheld scanners running picking-app to pull the items of each order. 40 devices are in service across the three depots. The scanner_devices table lists each device with its depot, model, firmware version and last_push_at.

Firmware pushes are scheduled by the depot team through the device manager. A push goes to every device that is online at that moment. Devices that are out of range or off the charger receive it at their next sync. After a push a device restarts once and reloads its SKU list from picking-app.

A handheld shows "item not found" when the scanned SKU is not in the list on that device. That can happen when the list is still loading after a restart, and when inventory-sync has left SKUs marked stale and picking-app leaves them out of the list. It says nothing about whether the item is on the shelf.

The picking system accepts a scan only when the SKU is in the local list. Device-side logs show which list a device held at the time. Server-side logs show a request only when it reaches picking-app, so a scan that failed on the device may leave no server line at all.

Follow the instruction sheet in the depot office only for firmware pushes. For every other device problem, call the depot duty manager first. Do not push firmware to a device that is in the middle of a pick; wait for the end of its run.
