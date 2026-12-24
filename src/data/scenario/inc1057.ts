import type { Row } from '../schema';
import type { PlantedLog, ScenarioOutput } from '../scenario-types';
import { createRng, SEED } from '../rng';
import { metricId, rowId, tsToMinuteStamp } from '../../evidence/ids';
import { DAY_1057 as D, HOSTS, at, atOrAfter, before, line, patchRange } from './helpers';

export const INC1057_IDS = {
  firmwareChange: 'CFG-0429',
  coverage: 'COV-0318-01',
} as const;

export const DEVICE_COUNT = 40;
export const DEVICES_PUSHED = 38;
export const STALE_SKU_COUNT = 41;
/** The two handhelds that were offline during the push. */
export const UNPUSHED_DEVICES = ['HH-17', 'HH-33'] as const;
export const OLD_FIRMWARE = '4.1.2';
export const NEW_FIRMWARE = '4.2.0';

/** `HH-01` to `HH-40`. The generator uses the same ids for the background rows it replaces. */
export const deviceId = (n: number): string => `HH-${String(n).padStart(2, '0')}`;
/** `SKU-0007`. The stale ones are every seventh id from 7 to 287. */
export const skuId = (n: number): string => `SKU-${String(n).padStart(4, '0')}`;
export const staleSkuNumbers = (): number[] => Array.from({ length: STALE_SKU_COUNT }, (_, k) => 7 + 7 * k);

const SKU_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['Semi-skimmed milk 2L', 'dairy'],
  ['Free-range eggs 12 pack', 'dairy'],
  ['Salted butter 250g', 'dairy'],
  ['Natural yoghurt 500g', 'dairy'],
  ['Mature cheddar 400g', 'dairy'],
  ['Double cream 300ml', 'dairy'],
  ['Sourdough loaf', 'bakery'],
  ['Wholemeal rolls 6 pack', 'bakery'],
  ['Seeded bagels 5 pack', 'bakery'],
  ['Butter croissants 4 pack', 'bakery'],
  ['Bananas 5 pack', 'produce'],
  ['Baby spinach 200g', 'produce'],
  ['Vine tomatoes 500g', 'produce'],
  ['Brown onions 1kg', 'produce'],
  ['Red apples 6 pack', 'produce'],
  ['Carrots 1kg', 'produce'],
  ['Broccoli head', 'produce'],
  ['Lemons 4 pack', 'produce'],
  ['Basmati rice 1kg', 'pantry'],
  ['Penne pasta 500g', 'pantry'],
  ['Chopped tomatoes 400g', 'pantry'],
  ['Rolled oats 1kg', 'pantry'],
  ['Olive oil 500ml', 'pantry'],
  ['Plain flour 1.5kg', 'pantry'],
  ['Baked beans 4 pack', 'pantry'],
  ['Peanut butter 340g', 'pantry'],
  ['Frozen peas 900g', 'frozen'],
  ['Fish fingers 10 pack', 'frozen'],
  ['Vanilla ice cream 1L', 'frozen'],
  ['Oven chips 1kg', 'frozen'],
  ['Frozen berries 500g', 'frozen'],
  ['Sparkling water 6 pack', 'drinks'],
  ['Orange juice 1L', 'drinks'],
  ['Ground coffee 227g', 'drinks'],
  ['Black tea bags 80', 'drinks'],
  ['Apple juice 1L', 'drinks'],
  ['Chicken breast 500g', 'meat'],
  ['Beef mince 500g', 'meat'],
  ['Pork sausages 8 pack', 'meat'],
  ['Smoked salmon 120g', 'fish'],
  ['Cod fillets 2 pack', 'fish'],
];

function scannerDevices(): Row[] {
  const rows: Row[] = [];
  for (let n = 1; n <= DEVICE_COUNT; n++) {
    const id = deviceId(n);
    const pushed = !(UNPUSHED_DEVICES as readonly string[]).includes(id);
    rows.push({
      device_id: id,
      depot_id: `D${(n % 3) + 1}`,
      model: n % 4 === 0 ? 'HX-300' : 'HX-210',
      firmware: pushed ? NEW_FIRMWARE : OLD_FIRMWARE,
      last_push_at: pushed ? at(D, `13:30:${String((n * 3) % 60).padStart(2, '0')}`) : '2026-03-04T09:12:00Z',
    });
  }
  return rows;
}

function staleSkus(): Row[] {
  return staleSkuNumbers().map((n, k) => {
    const [name, category] = SKU_NAMES[k] as readonly [string, string];
    return {
      sku_id: skuId(n),
      name,
      category,
      sync_state: 'stale',
      last_synced_at: at(D, `13:${String(14 + ((k * 7) % 11)).padStart(2, '0')}:${String((k * 17) % 60).padStart(2, '0')}`),
      stock_level: (k * 13) % 70,
    };
  });
}

/** Scan error rate in percent: climbs after 13:35, peaks at 9% at 13:55 and 14:00, no data while the shipper is down. */
const SCAN_SHAPE: Record<string, number | null> = {
  '13:35': 0.4,
  '13:40': 1.6,
  '13:45': 3.9,
  '13:50': 6.4,
  '13:55': 9.0,
  '14:00': 9.0,
  '15:15': 0.4,
};

/** Inventory queue depth: rises from 13:40, peaks at 14:30, drains by 15:00. */
const QUEUE_SHAPE: Record<string, number> = {
  '13:40': 120,
  '13:45': 260,
  '13:50': 410,
  '13:55': 590,
  '14:00': 780,
  '14:05': 960,
  '14:10': 1120,
  '14:15': 1240,
  '14:20': 1310,
  '14:25': 1350,
  '14:30': 1380,
  '14:35': 1000,
  '14:40': 520,
  '14:45': 260,
  '14:50': 120,
  '14:55': 60,
};

export function buildInc1057(): ScenarioOutput {
  const rng = createRng(SEED + 1057);
  const pk = (HOSTS['picking-app'] as readonly string[])[0] as string;
  const inv = (HOSTS['inventory-sync'] as readonly string[])[0] as string;
  const gapFrom = at(D, '14:02');
  const gapTo = at(D, '15:11');

  const logs: PlantedLog[] = [
    line(at(D, '13:21:15'), 'inventory-sync', 'WARN', inv, 'rate limited feed=supplier-b retry_after_s=600'),
    line(at(D, '13:30:41'), 'picking-app', 'INFO', pk, `firmware push complete version=${NEW_FIRMWARE} devices_updated=${DEVICES_PUSHED} devices_skipped=${DEVICE_COUNT - DEVICES_PUSHED}`),
    line(at(D, '13:42:08'), 'inventory-sync', 'WARN', inv, 'sync queue growing depth=140 target=100'),
    line(at(D, '13:58:12'), 'picking-app', 'WARN', pk, 'scan lookup returned not_found count=57 window_s=60'),
    line(at(D, '13:58:50'), 'inventory-sync', 'WARN', inv, 'sync queue growing depth=650 target=100'),
    line(at(D, '14:00:30'), 'picking-app', 'WARN', pk, 'scan lookup returned not_found count=61 window_s=60'),
    line(at(D, '14:01:50'), 'picking-app', 'WARN', pk, 'log shipper buffer high backlog=18000'),
    line(at(D, '14:17:22'), 'inventory-sync', 'WARN', inv, 'sync queue growing depth=1260 target=100'),
    line(at(D, '14:33:05'), 'inventory-sync', 'INFO', inv, 'sync queue draining depth=1010 target=100'),
    line(at(D, '14:55:40'), 'inventory-sync', 'INFO', inv, 'sync queue back under target depth=60 target=100'),
    line(at(D, '15:12:30'), 'picking-app', 'INFO', pk, 'log shipper reconnected'),
  ];

  const scan = patchRange('scan_error_rate', at(D, '13:00'), at(D, '16:00'), (ts) => {
    if (atOrAfter(ts, at(D, '14:05')) && before(ts, at(D, '15:15'))) return null;
    const hm = ts.slice(11, 16);
    const v = SCAN_SHAPE[hm];
    return v !== undefined ? v : 0.4;
  });
  const queue = patchRange('inventory_queue_depth', at(D, '13:00'), at(D, '16:00'), (ts) => {
    return QUEUE_SHAPE[ts.slice(11, 16)] ?? 36 + rng.int(-5, 5);
  });

  return {
    logs,
    // The shipper was down: no picking-app line exists inside the coverage gap.
    suppress: [{ service: 'picking-app', from: gapFrom, to: gapTo, textContains: '' }],
    metricPatches: [scan, queue],
    deploys: [],
    configChanges: [
      {
        id: INC1057_IDS.firmwareChange,
        ts: at(D, '13:30'),
        service: 'picking-app',
        key: 'handheld_firmware',
        old: OLD_FIRMWARE,
        new: NEW_FIRMWARE,
        actor: 'ops.mkhan',
        ticket: 'OPS-2318',
      },
    ],
    tableRows: {
      log_coverage: [
        { coverage_id: INC1057_IDS.coverage, service: 'picking-app', from_ts: gapFrom, to_ts: gapTo, reason: 'shipper_down' },
      ],
      scanner_devices: scannerDevices(),
      skus: staleSkus(),
    },
    keys: {
      'inc1057.coverageRow': rowId('log_coverage', INC1057_IDS.coverage),
      'inc1057.firmwareChange': INC1057_IDS.firmwareChange,
      'inc1057.deviceRow': rowId('scanner_devices', deviceId(1)),
      'inc1057.staleSkuRow': rowId('skus', skuId(7)),
      'inc1057.queueDepthMetric': metricId('inventory_queue_depth', tsToMinuteStamp(at(D, '14:00'))),
      'inc1057.scanErrorPeak': metricId('scan_error_rate', tsToMinuteStamp(at(D, '13:55'))),
    },
  };
}
