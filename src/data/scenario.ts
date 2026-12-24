import type { ScenarioOutput } from './scenario-types';

/**
 * The planted incidents and traps (docs/plan.md 3.4). Stub: the scenario work order fills this in.
 * Everything must stay deterministic: no Date.now, no Math.random.
 */
export function buildScenario(): ScenarioOutput {
  return { logs: [], suppress: [], metricPatches: [], deploys: [], configChanges: [], tableRows: {}, keys: {} };
}
