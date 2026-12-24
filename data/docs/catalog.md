---
kind: catalog
title: Service catalog
---
# Service catalog

Northfield Fresh is an online grocer with three dark stores, D1 to D3, and four delivery zones. The ordering system has six services. Orders are placed, picked and delivered. Money is out of scope: none of the services handles it. The company and every name in this catalog are invented for a demonstration.

The delivery zones are Z1 Millbank, Z2 Eastgate, Z3 Harbour Row and Z4 Hillcrest. Each zone is served from one depot, recorded in zones.depot_id. Z2 is the largest zone by stops per run.

The depots are dark stores: no public entrance, pickers only. D1, D2 and D3 each hold their own stock, handheld scanners and drivers. An order is picked at the depot that serves the zone of the order.

storefront-api serves the shop front end. It asks slot-scheduler for bookable slots, reads stock levels from the skus table and writes orders. It owns the orders table. When slot-scheduler has nothing to offer, storefront-api still answers with HTTP 200 and an empty list.

<!-- key: inc1042.disconfirmCatalog -->
slot-scheduler works out the bookable delivery slots for each zone. It reads only the zones and capacity_profiles tables and does not call inventory-sync or any other service. It owns the slots table. Its log lines carry zone, capacity_profile, capacity and slots_offered.

inventory-sync pulls stock levels from two supplier feeds, supplier-a and supplier-b, and writes them to the skus table. It calls only the suppliers. It owns the skus table, including sync_state and last_synced_at. Nothing else writes stock levels.

picking-app is the handheld scanner app that pickers use. It reads orders and skus and records every scan. It owns the scanner_devices table: device, depot, model, firmware and last_push_at. It does not call slot-scheduler.

route-planner builds each driver's stop order per zone per run. It reads orders, zones and drivers, and writes route_runs. Its settings include solver_timeout_ms. It does not call inventory-sync or slot-scheduler.

notify sends order and delivery messages. It reads orders and route_runs and keeps its own message queue. The metric notify_queue_age_s measures how long the oldest message has waited. It owns no tables.

Other tables: zone_audit records every change to a zone, such as creation or a profile assignment, with the time and the actor. capacity_profiles holds the profiles. log_coverage records gaps in the central log store. drivers lists the people on routes; names and contact references in it are restricted.

Ownership: storefront-api and slot-scheduler belong to the Shop team. inventory-sync belongs to the Supply team. picking-app belongs to Depot Tech. route-planner and notify belong to Fulfilment. Zones and capacity profiles are changed by the depot duty manager in the ops console, or by a database migration.

Every service writes key=value log lines. Deploys and config changes are recorded in the change list with a ticket and the actor. Zone changes are also recorded in zone_audit. When you need to know whether one service can affect another, this catalog is the reference: a service can only be affected through what it reads and calls.
