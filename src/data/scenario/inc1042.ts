import type { Row } from '../schema';
import type { PlantedLog, ScenarioOutput } from '../scenario-types';
import { createRng, SEED } from '../rng';
import { demandAt } from '../gen/util';
import { parseTs } from '../../util/time';
import { metricId, rowId, tsToMinuteStamp } from '../../evidence/ids';
import { DAY_1042 as D, HOSTS, at, before, line, patchAll, patchRange, plus } from './helpers';

/** Ids reserved for this incident. Background rows must never reuse them. */
export const INC1042_IDS = {
  deployInventory: 'DEP-0231',
  deployScheduler: 'DEP-0232',
  auditCreate: 'ZA-0314-01',
  auditAssign: 'ZA-0314-02',
} as const;

const Z3_CREATED = at(D, '05:48');
const Z3_ASSIGNED = at(D, '08:41');

/** Shape of the inventory-sync slowdown, one value per 5-minute point (UTC `HH:MM`). */
const P95_SHAPE: Record<string, number> = {
  '06:00': 305,
  '06:05': 1760,
  '06:10': 2410,
  '06:15': 2340,
  '06:20': 2290,
  '06:25': 610,
  '06:30': 330,
  '06:35': 300,
};
const QUEUE_SHAPE: Record<string, number> = {
  '06:00': 26,
  '06:05': 210,
  '06:10': 640,
  '06:15': 920,
  '06:20': 760,
  '06:25': 230,
  '06:30': 70,
  '06:35': 31,
};

/** Windows the zone offers on a quiet day (std-sat), as the other zones do in the background. */
const Z3_WINDOWS = 14;

function slotsZ3(rng: ReturnType<typeof createRng>) {
  const first = at(D, '05:50');
  const dropAt = at(D, '06:10');
  const recoverAt = at(D, '08:45');
  return patchAll('slots_offered_z3', (ts) => {
    if (before(ts, first)) return null; // zone did not exist yet
    if (before(ts, dropAt)) return 12; // default-profile fallback: 12 windows
    if (before(ts, recoverAt)) return 0; // v2.8.0: no profile means capacity 0
    if (ts === recoverAt) return 12; // the recovery shows at this point
    // From here on a normal day, shaped like the other zones.
    const dip = Math.round(demandAt(parseTs(ts)) * 4) + rng.int(-1, 1);
    return Z3_WINDOWS - Math.min(5, Math.max(0, dip));
  });
}

export function buildInc1042(): ScenarioOutput {
  const rng = createRng(SEED + 1042);
  const logs: PlantedLog[] = [];
  const [ss1, ss2] = HOSTS['slot-scheduler'] as readonly [string, string];
  const [sf1, sf2] = HOSTS['storefront-api'] as readonly [string, string];
  const inv = (HOSTS['inventory-sync'] as readonly string[])[0] as string;

  // Before the deploy: the scheduler silently falls back to the default profile.
  logs.push(
    line(at(D, '05:55:04'), 'slot-scheduler', 'WARN', ss1, 'zone=Z3 capacity_profile=null fallback=std-default capacity=24 slots_offered=12', 'inc1042.fallbackLog'),
    line(at(D, '06:00:04'), 'slot-scheduler', 'WARN', ss2, 'zone=Z3 capacity_profile=null fallback=std-default capacity=24 slots_offered=12'),
    line(at(D, '06:05:04'), 'slot-scheduler', 'WARN', ss1, 'zone=Z3 capacity_profile=null fallback=std-default capacity=24 slots_offered=12'),
    line(at(D, '06:10:21'), 'slot-scheduler', 'INFO', ss1, 'service started version=2.8.0'),
    line(at(D, '06:10:44'), 'slot-scheduler', 'INFO', ss2, 'service started version=2.8.0'),
  );

  // After the deploy: 30 lines, one every five minutes, 06:12 to 08:37.
  for (let k = 0; k < 30; k++) {
    const minute = 12 + 5 * k;
    const hh = String(Math.floor(minute / 60) + 6).padStart(2, '0');
    const mm = String(minute % 60).padStart(2, '0');
    const sec = k === 0 ? 7 : (7 + 13 * k) % 60;
    const tag = k === 0 ? 'inc1042.nullProfileLogFirst' : k === 29 ? 'inc1042.nullProfileLogLast' : undefined;
    logs.push(
      line(
        at(D, `${hh}:${mm}:${String(sec).padStart(2, '0')}`),
        'slot-scheduler',
        'WARN',
        k % 2 === 0 ? ss2 : ss1,
        'zone=Z3 capacity_profile=null capacity=0 slots_offered=0',
        tag,
      ),
    );
  }

  // Ops assigns a profile at 08:41; slots return at 08:44.
  logs.push(
    line(at(D, '08:42:03'), 'slot-scheduler', 'INFO', ss1, 'zone config reloaded zone=Z3 capacity_profile=std-sat'),
    line(at(D, '08:44:07'), 'slot-scheduler', 'INFO', ss2, 'zone=Z3 capacity_profile=std-sat capacity=28 slots_offered=12', 'inc1042.recoveryLog'),
  );

  // Silent failure: the storefront answers 200 with zero slots all morning.
  logs.push(
    line(at(D, '05:58:20'), 'storefront-api', 'INFO', sf1, 'GET /slots zone=Z3 status=200 slots=12'),
    line(at(D, '06:06:41'), 'storefront-api', 'INFO', sf2, 'GET /slots zone=Z3 status=200 slots=12'),
  );
  for (let k = 0; k < 15; k++) {
    const t = plus(at(D, '06:14:30'), 600 * k);
    logs.push(
      line(t, 'storefront-api', 'INFO', k % 2 === 0 ? sf1 : sf2, 'GET /slots zone=Z3 status=200 slots=0', k === 7 ? 'inc1042.storefront200Log' : undefined),
    );
  }
  logs.push(line(at(D, '08:46:12'), 'storefront-api', 'INFO', sf1, 'GET /slots zone=Z3 status=200 slots=12'));

  // Red herring: inventory-sync slows down from 06:01 to 06:24.
  logs.push(line(at(D, '06:01:10'), 'inventory-sync', 'INFO', inv, 'service started version=4.2.0'));
  for (let k = 0; k < 12; k++) {
    logs.push(
      line(plus(at(D, '06:03:12'), 105 * k), 'inventory-sync', 'WARN', inv, 'upstream timeout feed=supplier-a after_ms=5000', k === 0 ? 'inc1042.inventoryTimeoutLog' : undefined),
    );
  }
  logs.push(line(at(D, '06:25:10'), 'inventory-sync', 'INFO', inv, 'upstream ok feed=supplier-a duration_ms=312'));

  const tableRows: ScenarioOutput['tableRows'] = {
    zones: [
      {
        zone_id: 'Z3',
        name: 'Harbour Row',
        depot_id: 'D2',
        capacity_profile_id: 'std-sat',
        created_at: Z3_CREATED,
        updated_at: Z3_ASSIGNED,
      },
    ],
    zone_audit: [
      {
        audit_id: INC1042_IDS.auditCreate,
        zone_id: 'Z3',
        ts: Z3_CREATED,
        field: 'zone_created',
        old_value: null,
        new_value: 'capacity_profile_id=null',
        actor: 'migration:m_0147',
      },
      {
        audit_id: INC1042_IDS.auditAssign,
        zone_id: 'Z3',
        ts: Z3_ASSIGNED,
        field: 'capacity_profile_id',
        old_value: null,
        new_value: 'std-sat',
        actor: 'ops.rpatel',
      },
    ] satisfies Row[],
  };

  const p95 = patchRange('inventory_p95_ms', at(D, '05:30'), at(D, '07:00'), (ts) => {
    const hm = ts.slice(11, 16);
    return P95_SHAPE[hm] ?? 300 + rng.int(-14, 14);
  });
  const queue = patchRange('inventory_queue_depth', at(D, '05:30'), at(D, '07:00'), (ts) => {
    const hm = ts.slice(11, 16);
    return QUEUE_SHAPE[hm] ?? 27 + rng.int(-5, 5);
  });

  return {
    logs,
    // Z3 did not exist before 05:48, and during the outage the planted lines are the only Z3 story.
    suppress: [
      { service: 'slot-scheduler', from: '2026-03-09T00:00:00Z', to: at(D, '08:45'), textContains: 'zone=Z3' },
      { service: 'storefront-api', from: '2026-03-09T00:00:00Z', to: at(D, '08:45'), textContains: 'zone=Z3' },
    ],
    metricPatches: [slotsZ3(rng), p95, queue],
    deploys: [
      {
        id: INC1042_IDS.deployInventory,
        ts: at(D, '06:01'),
        service: 'inventory-sync',
        version: '4.2.0',
        summary: 'Batched supplier feed client: batch size raised to 500 items per request.',
      },
      {
        id: INC1042_IDS.deployScheduler,
        ts: at(D, '06:10'),
        service: 'slot-scheduler',
        version: '2.8.0',
        summary: 'Capacity rules update: a zone with a missing capacity profile now gets capacity 0 and offers no slots. Before, it fell back to std-default.',
      },
    ],
    configChanges: [],
    tableRows,
    keys: {
      'inc1042.zoneAuditCreate': rowId('zone_audit', INC1042_IDS.auditCreate),
      'inc1042.zoneAuditAssign': rowId('zone_audit', INC1042_IDS.auditAssign),
      'inc1042.zonesRow': rowId('zones', 'Z3'),
      'inc1042.deployV280': INC1042_IDS.deployScheduler,
      'inc1042.deployInventory': INC1042_IDS.deployInventory,
      'inc1042.metricZ3Drop': metricId('slots_offered_z3', tsToMinuteStamp(at(D, '06:10'))),
      'inc1042.metricZ3Recover': metricId('slots_offered_z3', tsToMinuteStamp(at(D, '08:45'))),
      'inc1042.metricInventoryPeak': metricId('inventory_p95_ms', tsToMinuteStamp(at(D, '06:10'))),
      'inc1042.disconfirmMetricZ1': metricId('slots_offered_z1', tsToMinuteStamp(at(D, '06:15'))),
    },
  };
}
