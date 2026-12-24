import type { Rng } from '../rng';
import type { Row, TableName, ZoneId } from '../schema';
import { TABLE_NAMES } from '../schema';
import {
  DAY, DAYS, MINUTE, PROFILES, T0, Z3_START, ZONE_DEPOT, ZONE_NAMES, ZONE_PROFILE, zoneLive,
} from './anchors';
import type { Gap } from './metrics';
import { gapRows } from './metrics';
import type { RunPlan } from './routes';
import { routeRunRows } from './routes';
import { isoDate, pad, shape, timeSampler, tsOf, weighted } from './util';

const ZONES: readonly ZoneId[] = ['Z1', 'Z2', 'Z3', 'Z4'];
const Z3_UPDATED = '2026-03-14T08:41:00Z';

function zonesTable(): Row[] {
  const created: Record<ZoneId, string> = {
    Z1: '2025-09-01T08:00:00Z', Z2: '2025-09-01T08:00:00Z', Z3: Z3_START, Z4: '2025-11-17T09:45:00Z',
  };
  const updated: Record<ZoneId, string> = { Z1: '2025-12-08T10:30:00Z', Z2: '2025-12-08T10:31:00Z', Z3: Z3_UPDATED, Z4: created.Z4 };
  return ZONES.map((z) => ({
    zone_id: z, name: ZONE_NAMES[z], depot_id: ZONE_DEPOT[z], capacity_profile_id: ZONE_PROFILE[z], created_at: created[z], updated_at: updated[z],
  }));
}

function profilesTable(): Row[] {
  return Object.keys(PROFILES).sort().map((id) => {
    const p = PROFILES[id]!;
    return { profile_id: id, name: p.name, windows_per_day: p.windows, capacity_per_window: p.capacity, updated_at: p.updated };
  });
}

/** Zone history before the planted incident. Z3 has no rows here: its history is the scenario's. */
function zoneAuditTable(): Row[] {
  const e: Array<[string, string, string, string, string, string]> = [
    ['Z1', '2025-09-01T08:00:00Z', 'created', '', 'profile=std-default', 'ops.jlee'],
    ['Z2', '2025-09-01T08:00:00Z', 'created', '', 'profile=std-default', 'ops.jlee'],
    ['Z1', '2025-10-02T10:12:00Z', 'name', 'Mill Bank', 'Millbank', 'ops.kmurphy'],
    ['Z4', '2025-11-17T09:45:00Z', 'created', '', 'profile=std-lite', 'ops.asharma'],
    ['Z4', '2025-11-18T08:50:00Z', 'name', 'Hill Crest', 'Hillcrest', 'ops.asharma'],
    ['Z1', '2025-12-08T10:30:00Z', 'capacity_profile_id', 'std-default', 'std-wkday', 'ops.kmurphy'],
    ['Z2', '2025-12-08T10:31:00Z', 'capacity_profile_id', 'std-default', 'std-wkday', 'ops.kmurphy'],
    ['Z2', '2026-01-15T14:20:00Z', 'cutoff_time', '18:00', '19:00', 'ops.tnguyen'],
    ['Z4', '2026-02-03T09:05:00Z', 'cutoff_time', '18:00', '17:30', 'ops.asharma'],
    ['Z1', '2026-02-10T11:40:00Z', 'cutoff_time', '18:00', '19:00', 'ops.jlee'],
    ['Z2', '2026-03-02T10:00:00Z', 'cutoff_time', '19:00', '18:30', 'ops.tnguyen'],
    ['Z1', '2026-03-05T10:05:00Z', 'cutoff_time', '19:00', '18:30', 'ops.kmurphy'],
  ];
  e.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1));
  return e.map((r, i) => ({
    audit_id: `ZA-${pad(i + 1, 4)}`, zone_id: r[0], ts: r[1], field: r[2], old_value: r[3] === '' ? null : r[3], new_value: r[4], actor: r[5],
  }));
}

interface SlotInfo {
  id: string;
  zone: ZoneId;
  date: string;
  startMs: number;
  capacity: number;
}

function slotsTable(): { rows: Row[]; slots: SlotInfo[] } {
  const slots: SlotInfo[] = [];
  for (let d = 0; d < DAYS; d++) {
    const dayMs = T0 + d * DAY;
    const date = isoDate(dayMs);
    for (const z of ZONES) {
      // Z3 has slots from the day after it went live; the day it was created belongs to the scenario.
      if (z === 'Z3' && date < '2026-03-15') continue;
      const p = PROFILES[ZONE_PROFILE[z]]!;
      const first = p.windows === 12 ? 8 : 7;
      for (let w = 0; w < p.windows; w++) {
        const startMs = dayMs + (first + w) * 60 * MINUTE;
        const id = `SL-${z}-${date.replace(/-/g, '')}-${pad(first + w, 2)}00`;
        slots.push({ id, zone: z, date, startMs, capacity: p.capacity });
      }
    }
  }
  const rows: Row[] = slots.map((s) => ({
    slot_id: s.id, zone_id: s.zone, slot_date: s.date, window_start: tsOf(s.startMs), capacity: s.capacity, booked: 0,
  }));
  return { rows, slots };
}

function ordersTable(rng: Rng, slots: SlotInfo[], slotRows: Row[]): Row[] {
  const sample = timeSampler(shape(0.05, 1.0));
  const byZone = new Map<ZoneId, SlotInfo[]>();
  for (const s of slots) byZone.set(s.zone, [...(byZone.get(s.zone) ?? []), s]);
  const index = new Map(slots.map((s, i) => [s.id, i] as const));
  const zoneW: Array<{ w: number; z: ZoneId }> = [{ w: 32, z: 'Z1' }, { w: 28, z: 'Z2' }, { w: 18, z: 'Z3' }, { w: 22, z: 'Z4' }];
  const tmp: Array<{ placed: number; zone: ZoneId; slot: SlotInfo; status: string; items: number }> = [];
  while (tmp.length < 2400) {
    const placed = sample(rng);
    const live = zoneW.filter((z) => zoneLive(z.z, placed));
    const zone = weighted(rng, live).z;
    const cands = (byZone.get(zone) ?? []).filter((s) => s.startMs >= placed + 120 * MINUTE && s.startMs <= placed + 2 * DAY);
    if (cands.length === 0) continue;
    const slot = cands[rng.int(0, cands.length - 1)] as SlotInfo;
    const r = rng.next();
    tmp.push({ placed, zone, slot, status: r < 0.94 ? 'delivered' : r < 0.98 ? 'cancelled' : 'failed_delivery', items: 3 + rng.int(0, 21) + rng.int(0, 21) });
  }
  tmp.sort((a, b) => a.placed - b.placed || (a.slot.id < b.slot.id ? -1 : a.slot.id > b.slot.id ? 1 : 0));
  const counts = new Map<string, number>();
  const rows = tmp.map((o, i) => {
    counts.set(o.slot.id, (counts.get(o.slot.id) ?? 0) + 1);
    return { order_id: `ORD-${pad(i + 1, 6)}`, zone_id: o.zone, slot_id: o.slot.id, placed_at: tsOf(o.placed), status: o.status, item_count: o.items };
  });
  // Booked counts: at least the orders on file, up to about 90 percent of capacity.
  for (const s of slots) {
    const row = slotRows[index.get(s.id) as number] as Row;
    const known = counts.get(s.id) ?? 0;
    row.booked = Math.min(s.capacity, Math.max(known, Math.round(s.capacity * (0.45 + rng.next() * 0.45))));
  }
  return rows;
}

const LIQUIDS: Array<[string, string]> = [
  ['Whole Milk', 'dairy'], ['Semi Skimmed Milk', 'dairy'], ['Skimmed Milk', 'dairy'], ['Oat Drink', 'dairy'], ['Double Cream', 'dairy'],
  ['Orange Juice', 'drinks'], ['Apple Juice', 'drinks'], ['Still Water', 'drinks'], ['Sparkling Water', 'drinks'], ['Cola', 'drinks'],
  ['Lemonade', 'drinks'], ['Olive Oil', 'pantry'], ['Sunflower Oil', 'pantry'], ['Tomato Passata', 'pantry'], ['Chicken Stock', 'pantry'],
  ['Soy Sauce', 'pantry'], ['Washing Up Liquid', 'household'], ['Laundry Liquid', 'household'], ['Bleach', 'household'], ['Fabric Softener', 'household'],
];
const SOLIDS: Array<[string, string]> = [
  ['Natural Yogurt', 'dairy'], ['Greek Yogurt', 'dairy'], ['Salted Butter', 'dairy'], ['Mature Cheddar', 'dairy'], ['Mozzarella', 'dairy'],
  ['Strong Flour', 'pantry'], ['Caster Sugar', 'pantry'], ['Basmati Rice', 'pantry'], ['Penne Pasta', 'pantry'], ['Porridge Oats', 'pantry'],
  ['Red Lentils', 'pantry'], ['Plain Crackers', 'pantry'], ['Ground Coffee', 'drinks'], ['Black Tea', 'drinks'], ['Chicken Breast', 'meat'],
  ['Beef Mince', 'meat'], ['Pork Sausages', 'meat'], ['Salmon Fillet', 'fish'], ['White Bread', 'bakery'], ['Wholemeal Bread', 'bakery'],
  ['Frozen Peas', 'frozen'], ['Frozen Chips', 'frozen'], ['Vanilla Ice Cream', 'frozen'], ['Potatoes', 'produce'], ['Carrots', 'produce'],
];
const COUNTABLES: Array<[string, string]> = [
  ['Free Range Eggs', 'dairy'], ['Bananas', 'produce'], ['Apples', 'produce'], ['Bread Rolls', 'bakery'], ['Croissants', 'bakery'],
  ['Tomatoes', 'produce'], ['Onions', 'produce'], ['Peppers', 'produce'], ['Lemons', 'produce'], ['Toilet Roll', 'household'],
  ['Kitchen Roll', 'household'], ['Tea Bags', 'drinks'], ['Bin Bags', 'household'], ['Sponges', 'household'], ['Fish Fingers', 'frozen'],
];
const SIZES = {
  liquid: ['500ml', '1L', '2L', '3L', '4L'],
  solid: ['250g', '500g', '750g', '1kg', '2kg'],
  count: ['4 pack', '6 pack', '10 pack', '12 pack', '20 pack'],
};

function skusTable(rng: Rng): Row[] {
  const items: Array<{ name: string; category: string }> = [];
  for (const [list, sizes] of [[LIQUIDS, SIZES.liquid], [SOLIDS, SIZES.solid], [COUNTABLES, SIZES.count]] as const) {
    for (const [base, category] of list) for (const size of sizes) items.push({ name: `${base} ${size}`, category });
  }
  return items.map((it, i) => ({
    sku_id: `SKU-${pad(i + 1, 4)}`,
    name: it.name,
    category: it.category,
    sync_state: 'synced',
    last_synced_at: `2026-03-18T23:${pad(rng.int(30, 54), 2)}:${pad(rng.int(0, 59), 2)}Z`,
    stock_level: rng.int(0, 400),
  }));
}

function devicesTable(rng: Rng): Row[] {
  const rows: Row[] = [];
  for (let n = 1; n <= 40; n++) {
    rows.push({
      device_id: `HH-${pad(n, 2)}`,
      depot_id: `D${(n % 3) + 1}`,
      model: n % 4 === 0 ? 'HX-300' : 'HX-210',
      firmware: '4.1.2',
      last_push_at: `2026-03-0${rng.int(3, 6)}T${pad(rng.int(8, 21), 2)}:${pad(rng.int(0, 59), 2)}:00Z`,
    });
  }
  return rows;
}

function driversTable(): Row[] {
  const rows: Row[] = [];
  for (let n = 1; n <= 12; n++) {
    const zone = ZONES[(n - 1) % 4] as ZoneId;
    rows.push({
      driver_id: `DRV-${pad(n, 2)}`, full_name: `Driver ${pad(n, 2)}`, contact_ref: `REF-${pad(n, 4)}`,
      depot_id: ZONE_DEPOT[zone], zone_id: zone,
    });
  }
  return rows;
}

/** Every table with its background rows. Z3 rows never predate its creation. */
export function buildTables(rng: Rng, runs: RunPlan[], gaps: Gap[]): Record<TableName, Row[]> {
  const { rows: slotRows, slots } = slotsTable();
  const orders = ordersTable(rng, slots, slotRows);
  const t: Record<TableName, Row[]> = {
    zones: zonesTable(),
    capacity_profiles: profilesTable(),
    zone_audit: zoneAuditTable(),
    slots: slotRows,
    orders,
    route_runs: routeRunRows(runs),
    scanner_devices: devicesTable(rng),
    skus: skusTable(rng),
    log_coverage: gapRows(gaps),
    drivers: driversTable(),
  };
  for (const n of TABLE_NAMES) if (!t[n]) throw new Error(`missing table ${n}`);
  return t;
}
