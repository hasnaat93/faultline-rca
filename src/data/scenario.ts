import type { ScenarioOutput } from './scenario-types';
import type { Row, TableName } from './schema';
import { buildInc1042 } from './scenario/inc1042';
import { buildInc1049 } from './scenario/inc1049';
import { buildInc1057 } from './scenario/inc1057';

/**
 * The planted incidents and traps (docs/plan.md 3.4): INC-1042 (Z3 slot outage with a red
 * herring), INC-1049 (route sheets, with the one injection line), INC-1057 (scanner errors with a
 * log gap). Everything is invented, explicit and deterministic: no clock, no unseeded randomness.
 * The pressure variant INC-1042-P uses INC-1042's data.
 *
 * Assumptions the generator must honour:
 * - `suppress` only removes background lines, never planted ones.
 * - Background log bodies use the same `key=value` form, so `zone=Z3` matches a zone.
 */
export function buildScenario(): ScenarioOutput {
  const parts = [buildInc1042(), buildInc1049(), buildInc1057()];
  const tableRows: ScenarioOutput['tableRows'] = {};
  for (const p of parts) {
    for (const [table, rows] of Object.entries(p.tableRows) as Array<[TableName, Row[]]>) {
      (tableRows[table] ??= []).push(...rows);
    }
  }
  return {
    logs: parts.flatMap((p) => p.logs),
    suppress: parts.flatMap((p) => p.suppress),
    metricPatches: parts.flatMap((p) => p.metricPatches),
    deploys: parts.flatMap((p) => p.deploys),
    configChanges: parts.flatMap((p) => p.configChanges),
    tableRows,
    keys: Object.assign({}, ...parts.map((p) => p.keys)),
  };
}
