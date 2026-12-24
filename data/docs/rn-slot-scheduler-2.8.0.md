---
kind: release_note
title: Release notes: slot-scheduler 2.8.0
---
# slot-scheduler 2.8.0 (2026-03-14)

<!-- key: inc1042.releaseNote -->
From 2.8.0, a zone with no capacity profile gets capacity 0 instead of falling back to the std-default profile. Before 2.8.0 the scheduler quietly used std-default for any zone whose capacity_profile_id was empty. From 2.8.0 it offers no slots for such a zone and logs a WARN line with capacity_profile=null capacity=0 slots_offered=0.

Why: the fallback hid zones that had never been set up, and it offered slots that depot staff had not planned for. From 2.8.0 the scheduler wants an explicit profile for every zone.

Operations: before 2.8.0 a new zone could go live with no profile. Create the zone and assign its profile in the same change. A zone without a profile still answers on the storefront with HTTP 200 and an empty slot list.

No schema change and no new config keys. The recompute interval is unchanged. Rolling back to 2.7.x brings the std-default fallback back.

Also fixed: slots for windows that start after 22:00 were dated a day early in the log. There was no customer-visible effect.
