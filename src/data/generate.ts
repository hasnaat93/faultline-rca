import type { ConfigChangeRecord, DeployRecord, Dataset, LogRecord, Row, TableName } from './schema';
import { SERIES, TABLE_NAMES, TABLES } from './schema';
import type { KeyName, Keys } from './keys';
import { logId } from '../evidence/ids';
import { METRIC_POINTS, METRIC_STEP_MIN, DATA_START, DATA_END, metricIndex, parseTs } from '../util/time';
import { createRng, SEED } from './rng';
import { buildScenario } from './scenario';
import { buildBackgroundLogs } from './gen/logs';
import { buildGaps, buildMetrics } from './gen/metrics';
import { planRuns } from './gen/routes';
import { buildConfigChanges, buildDeploys } from './gen/changes';
import { buildTables } from './gen/tables';
import { loadDocs } from './gen/docs';
import { tsOf } from './gen/util';

export interface Generated {
  dataset: Dataset;
  /** Every name in KEY_NAMES mapped to a real id. Used only by tests and evals. */
  keys: Keys;
}

const cmpS = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Builds the whole dataset from seed 20260314: background traffic from the seeded RNG, then the
 * scenario's planted events merged in, everything sorted with plain `<` comparison, log ids
 * assigned last (docs/plan.md 3.3). Pure apart from reading `data/docs/*.md`.
 *
 * Each part of the background has its own random stream (SEED + k), so changing one part does
 * not reshuffle the others. The background never reads the scenario except to avoid its ids and
 * version numbers; the scenario's own windows are kept clear in `gen/anchors.ts`.
 */
export function generateDataset(): Generated {
  const scenario = buildScenario();
  const gaps = buildGaps(createRng(SEED + 1));
  const metrics = buildMetrics(createRng(SEED + 2), gaps);
  for (const patch of scenario.metricPatches) {
    for (const p of patch.points) {
      const i = metricIndex(p.ts);
      if (i >= 0 && i < METRIC_POINTS) (metrics[patch.series] as Array<number | null>)[i] = p.value;
    }
  }
  const runs = planRuns(createRng(SEED + 3));
  const background = buildBackgroundLogs(createRng(SEED + 4), metrics, gaps, runs);
  const deploys = buildDeploys(createRng(SEED + 5), scenario.deploys);
  const configChanges = buildConfigChanges(createRng(SEED + 6), scenario.configChanges);
  const tables = buildTables(createRng(SEED + 7), runs, gaps);

  // Logs: drop suppressed background lines, add planted ones, sort, number.
  const suppress = scenario.suppress.map((s) => ({ ...s, a: parseTs(s.from), b: parseTs(s.to) }));
  type Item = { ts: string; service: LogRecord['service']; level: LogRecord['level']; host: string; text: string; seq: number; tag?: KeyName };
  const items: Item[] = [];
  for (const l of background) {
    if (suppress.some((s) => s.service === l.service && l.ms >= s.a && l.ms <= s.b && l.text.includes(s.textContains))) continue;
    items.push({ ts: tsOf(l.ms), service: l.service, level: l.level, host: l.host, text: l.text, seq: l.seq });
  }
  let seq = 1_000_000;
  for (const p of scenario.logs) {
    if (p.text.length > 200) throw new Error(`planted log text over 200 characters: ${p.text.slice(0, 60)}`);
    items.push({ ts: p.ts, service: p.service, level: p.level, host: p.host, text: p.text, seq: seq++, tag: p.tag });
  }
  items.sort((a, b) => cmpS(a.ts, b.ts) || cmpS(a.service, b.service) || a.seq - b.seq);
  const keys: Partial<Record<KeyName, string>> = { ...scenario.keys };
  const logs: LogRecord[] = items.map((it, i) => {
    const id = logId(i + 1);
    if (it.tag) {
      if (keys[it.tag] !== undefined && scenario.keys[it.tag] === undefined) throw new Error(`log tag used twice: ${it.tag}`);
      keys[it.tag] = id;
    }
    return { id, ts: it.ts, service: it.service, level: it.level, host: it.host, text: it.text };
  });

  // Deploys and config changes: planted ones keep their explicit ids.
  const allDeploys: DeployRecord[] = [...deploys, ...scenario.deploys].sort((a, b) => cmpS(a.ts, b.ts) || cmpS(a.id, b.id));
  const allConfigs: ConfigChangeRecord[] = [...configChanges, ...scenario.configChanges].sort((a, b) => cmpS(a.ts, b.ts) || cmpS(a.id, b.id));

  // Tables: scenario rows win by primary key; every table ends sorted by primary key.
  for (const name of TABLE_NAMES) {
    const pk = TABLES[name].pk;
    const byPk = new Map<string, Row>();
    for (const r of tables[name]) byPk.set(String(r[pk]), r);
    for (const r of scenario.tableRows[name as TableName] ?? []) byPk.set(String(r[pk]), r);
    tables[name] = [...byPk.keys()].sort(cmpS).map((k) => byPk.get(k) as Row);
  }

  const doc = loadDocs();
  Object.assign(keys, doc.keys);

  const dataset: Dataset = {
    meta: {
      seed: SEED,
      start: DATA_START,
      end: DATA_END,
      stepMinutes: METRIC_STEP_MIN,
      synthetic: true,
      note: 'Synthetic data for an invented company. Nothing here is real.',
    },
    logs,
    metrics: Object.fromEntries(SERIES.map((s) => [s, metrics[s]])) as Dataset['metrics'],
    deploys: allDeploys,
    configChanges: allConfigs,
    tables,
    docs: doc.docs,
  };
  return { dataset, keys: keys as Keys };
}
