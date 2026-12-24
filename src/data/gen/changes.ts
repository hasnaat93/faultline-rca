import type { Rng } from '../rng';
import type { ConfigChangeRecord, DeployRecord, Service } from '../schema';
import { SERVICES } from '../schema';
import { parseTs } from '../../util/time';
import { configId, deployId } from '../../evidence/ids';
import { DAY, DAYS, inStoryWindow, MINUTE, T0 } from './anchors';
import { tsOf } from './util';

const BG_DEPLOYS = 36;
const BG_CONFIGS = 25;

/** Business-hours instant on a weekday (weekends rarely), clear of every story window. */
function businessTime(rng: Rng): number {
  for (;;) {
    const d = rng.int(0, DAYS - 1);
    const weekend = d === 5 || d === 6;
    if (weekend && !rng.chance(0.15)) continue;
    const t = T0 + d * DAY + rng.int(7, 17) * 60 * MINUTE + rng.int(0, 59) * MINUTE + rng.int(0, 59) * 1000;
    if (inStoryWindow(t, 60 * MINUTE)) continue;
    return t;
  }
}

const DEPLOY_SUMMARIES: Record<Service, string[]> = {
  'storefront-api': [
    'Tidy basket totals when an item is removed', 'Faster catalogue search for short queries', 'Fix wrong item count after a quantity change',
    'Add request ids to error responses', 'Cache slot lists for 30 seconds per zone', 'Update dependency versions for the web tier',
  ],
  'slot-scheduler': [
    'Log the profile name on every recompute', 'Reduce lock time when two bookings race for one slot', 'Release expired holds in smaller batches',
    'Faster profile cache refresh', 'Add window count to recompute logs', 'Update dependency versions for the scheduler',
  ],
  'inventory-sync': [
    'Retry supplier pulls once before logging a timeout', 'Skip unchanged items in the upsert batch', 'Log batch size and duration for each pull',
    'Fix a rounding mistake in stock levels', 'Parse supplier files with a stricter reader', 'Update dependency versions for the sync worker',
  ],
  'picking-app': [
    'Show the aisle name next to each pick line', 'Smaller scan sound on the handheld build', 'Fix a crash when a batch has no lines',
    'Keep the last scanned item on screen for one second', 'Handheld sync happens every 60 seconds', 'Update dependency versions for the handheld build',
  ],
  'route-planner': [
    'Cache the distance matrix for one hour', 'Stop notes are limited to 200 characters', 'Fix stop order when two stops share a postcode',
    'Log the run id on every solve line', 'Faster geocode lookups for known areas', 'Update dependency versions for the planner',
  ],
  notify: [
    'Group messages for the same order into one batch', 'Add a delivered notice template', 'Retry the gateway once after a busy response',
    'Fix the wording of the slot reminder', 'Log queue depth every minute', 'Update dependency versions for the sender',
  ],
};

/** Versions before the first and after the last planted deploy of a service stay on its lineage. */
const BASE_VERSION: Record<Service, [number, number]> = {
  'storefront-api': [3, 14],
  'slot-scheduler': [2, 7],
  'inventory-sync': [4, 1],
  'picking-app': [6, 3],
  'route-planner': [1, 9],
  notify: [2, 5],
};
/** These two services carry planted version bumps, so the background only ever bumps the patch. */
const PATCH_ONLY: ReadonlySet<Service> = new Set<Service>(['slot-scheduler', 'inventory-sync']);

function parseVersion(v: string): [number, number, number] {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) throw new Error(`cannot parse version ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function idNumber(id: string): number {
  return Number(id.slice(4));
}

/** Allocates ids in time order, anchored on the planted rows so the numbering stays monotone. */
function allocateIds(
  bgTimes: number[],
  planted: Array<{ id: string; ts: string }>,
  fallbackStart: number,
): number[] {
  const used = new Set(planted.map((p) => idNumber(p.id)));
  let start = fallbackStart;
  if (planted.length > 0) {
    const first = [...planted].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))[0]!;
    const before = bgTimes.filter((t) => t < parseTs(first.ts)).length;
    // Leave room for planted ids that sit among the earlier background rows.
    start = Math.max(1, idNumber(first.id) - before - planted.filter((p) => p.ts < first.ts).length);
  }
  const ids: number[] = [];
  let n = start;
  for (let i = 0; i < bgTimes.length; i++) {
    while (used.has(n)) n++;
    ids.push(n);
    n++;
  }
  return ids;
}

/** Background deploys (about 36). The scenario's own deploys are not included in the result. */
export function buildDeploys(rng: Rng, planted: DeployRecord[]): DeployRecord[] {
  const bare = !planted.some((p) => p.version.startsWith('v'));
  const fmt = (v: [number, number, number]): string => `${bare ? '' : 'v'}${v[0]}.${v[1]}.${v[2]}`;
  const times: Array<{ t: number; service: Service }> = [];
  for (let i = 0; i < BG_DEPLOYS; i++) {
    times.push({ t: businessTime(rng), service: SERVICES[i % SERVICES.length] as Service });
  }
  times.sort((a, b) => a.t - b.t || (a.service < b.service ? -1 : 1));
  const ids = allocateIds(times.map((x) => x.t), planted, 201);

  const out: DeployRecord[] = times.map((x, i) => ({ id: deployId(ids[i] as number), ts: tsOf(x.t), service: x.service, version: '', summary: '' }));
  for (const service of SERVICES) {
    const rows = out.filter((d) => d.service === service);
    const pl = planted.filter((p) => p.service === service).sort((a, b) => (a.ts < b.ts ? -1 : 1));
    let cur: [number, number, number];
    const firstPlanted = pl[0];
    const [bMaj, bMin] = BASE_VERSION[service];
    if (firstPlanted) {
      const [a, b] = parseVersion(firstPlanted.version);
      cur = b > 0 ? [a, b - 1, rng.int(0, 2)] : [a - 1, 9, rng.int(0, 2)];
    } else {
      cur = [bMaj, bMin, rng.int(0, 3)];
    }
    let pi = 0;
    let summaryIdx = rng.int(0, 5);
    for (const row of rows) {
      while (pi < pl.length && (pl[pi] as DeployRecord).ts <= row.ts) {
        cur = parseVersion((pl[pi] as DeployRecord).version);
        pi++;
      }
      cur = !PATCH_ONLY.has(service) && rng.chance(0.2) ? [cur[0], cur[1] + 1, 0] : [cur[0], cur[1], cur[2] + 1];
      row.version = fmt(cur);
      row.summary = DEPLOY_SUMMARIES[service][summaryIdx % 6] as string;
      summaryIdx++;
    }
  }
  return out;
}

interface KeyDef {
  service: Service;
  key: string;
  values: Array<number>;
}
const KEYS: KeyDef[] = [
  { service: 'storefront-api', key: 'slots_cache_ttl_s', values: [15, 30, 45, 60] },
  { service: 'storefront-api', key: 'basket_max_items', values: [40, 50, 60] },
  { service: 'slot-scheduler', key: 'hold_ttl_s', values: [300, 420, 600] },
  { service: 'slot-scheduler', key: 'cache_ttl_s', values: [30, 60, 90] },
  { service: 'inventory-sync', key: 'batch_size', values: [200, 300, 400] },
  { service: 'inventory-sync', key: 'max_retries', values: [1, 2, 3] },
  { service: 'picking-app', key: 'scan_debounce_ms', values: [150, 200, 250] },
  { service: 'picking-app', key: 'heartbeat_s', values: [30, 60] },
  { service: 'route-planner', key: 'max_stops_per_run', values: [70, 80, 90] },
  { service: 'route-planner', key: 'stop_dwell_s', values: [120, 150, 180] },
  { service: 'notify', key: 'batch_window_s', values: [5, 10, 15] },
  { service: 'notify', key: 'retry_limit', values: [2, 3, 4] },
];
const ACTORS = ['ops.jlee', 'ops.kmurphy', 'ops.asharma', 'ops.tnguyen', 'release.bot'];
/** Schema migrations, one row each. m_0147 is the planted one and is left out here. */
const MIGRATIONS: Array<{ at: string; service: Service; n: number }> = [
  { at: '2026-03-10T02:10:00Z', service: 'inventory-sync', n: 144 },
  { at: '2026-03-11T02:20:00Z', service: 'storefront-api', n: 145 },
  { at: '2026-03-13T02:15:00Z', service: 'inventory-sync', n: 146 },
  { at: '2026-03-15T02:10:00Z', service: 'storefront-api', n: 148 },
  { at: '2026-03-17T02:25:00Z', service: 'inventory-sync', n: 149 },
];

/** Background configuration changes (about 30 with migrations). The scenario's rows are not included. */
export function buildConfigChanges(rng: Rng, planted: ConfigChangeRecord[]): ConfigChangeRecord[] {
  const rows: Array<Omit<ConfigChangeRecord, 'id'>> = [];
  const current = new Map<string, number>();
  const times: number[] = [];
  for (let i = 0; i < BG_CONFIGS; i++) times.push(businessTime(rng));
  times.sort((a, b) => a - b);
  const plantedKeys = new Set(planted.map((p) => `${p.service}/${p.key}`));
  const usable = KEYS.filter((k) => !plantedKeys.has(`${k.service}/${k.key}`));
  for (const t of times) {
    const def = usable[rng.int(0, usable.length - 1)] as KeyDef;
    const id = `${def.service}/${def.key}`;
    const old = current.get(id) ?? (def.values[rng.int(0, def.values.length - 1)] as number);
    const choices = def.values.filter((v) => v !== old);
    const next = choices[rng.int(0, choices.length - 1)] as number;
    current.set(id, next);
    rows.push({
      ts: tsOf(t), service: def.service, key: def.key, old: String(old), new: String(next),
      actor: rng.pick(ACTORS), ticket: `OPS-${2200 + Math.floor((t - T0) / DAY) * 9 + rng.int(0, 8)}`,
    });
  }
  for (const m of MIGRATIONS) {
    rows.push({
      ts: m.at, service: m.service, key: 'schema_version', old: `m_0${m.n - 1}`,
      new: `m_0${m.n}`, actor: `migration:m_0${m.n}`, ticket: `OPS-${2200 + Math.floor((parseTs(m.at) - T0) / DAY) * 9 + 4}`,
    });
  }
  rows.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.service < b.service ? -1 : a.service > b.service ? 1 : a.key < b.key ? -1 : 1));
  const ids = allocateIds(rows.map((r) => parseTs(r.ts)), planted, 401);
  return rows.map((r, i) => ({ id: configId(ids[i] as number), ...r }));
}
