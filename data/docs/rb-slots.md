---
kind: runbook
title: Runbook: delivery slots
---
# Delivery slots

Slot-scheduler works out the bookable delivery slots for each zone. Each zone points at one capacity profile through zones.capacity_profile_id. A profile sets windows_per_day and capacity_per_window. The slots offered for a zone are the windows that still have room, as shown to customers on the storefront.

Profiles are named. std-default is the general-purpose profile. std-sat is the Saturday profile, with later windows and more capacity per window. A profile change is picked up at the next recompute, which runs about every 5 minutes.

Zero slots with HTTP 200: when slot-scheduler offers nothing for a zone, storefront-api still answers GET /slots with status 200 and an empty list. The storefront treats that as a normal answer. The 5xx rate does not move and nothing pages. Customers see "no delivery slots available", and support usually hears first.

A zone can offer zero slots for four reasons: it has no capacity profile and the scheduler version treats that as capacity 0; the profile has capacity_per_window 0; every window is full; or the zone was closed on purpose, for example for a public holiday. Check them in that order. Read the release notes for the scheduler version that is running, because the first case depends on it.

Look at the zones row for the zone, then at zone_audit for the same zone. The zones row shows only the present. If someone assigned a profile an hour ago, the row looks healthy and the fault is visible only in zone_audit and in the logs from that time. Read the audit history before you decide that a zone was configured.

Slot-scheduler writes a log line for each zone with zone, capacity_profile, capacity and slots_offered: one INFO line per zone per hour when all is well, and a WARN line at every recompute while a zone has no usable profile. A WARN line with capacity=0 means the zone was given no capacity. The metrics slots_offered_z1 to slots_offered_z4 show the same thing as a chart. If one zone is flat at 0 while the others are normal, the cause is local to that zone.

Assigning or changing a capacity profile is done by the depot duty manager in the ops console, with a ticket. On-call does not edit zones directly. Slots return at the next recompute. A restart of slot-scheduler does not create capacity, so it will not clear a zero-slot zone that has a configuration cause.
