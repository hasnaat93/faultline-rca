import type { Rng } from '../rng';
import type { Row, ZoneId } from '../schema';
import { DAY, DAYS, MINUTE, ROUTE_TIMEOUT_MS_AT, T0, zoneLive } from './anchors';
import { bell, dateStamp, hhmm, isoDate, tsOf } from './util';

/** Nominal planner run times (UTC minutes of day): 05:30, 07:30 and 12:30. */
const RUN_MINUTES = [330, 450, 750] as const;
export const STOPS: Record<ZoneId, [number, number]> = { Z1: [26, 30], Z2: [59, 63], Z3: [32, 36], Z4: [20, 24] };
const SOLVE: Record<ZoneId, [number, number]> = { Z1: [1780, 2020], Z2: [6500, 7600], Z3: [2300, 2700], Z4: [1380, 1620] };
const ZONE_ORDER: readonly ZoneId[] = ['Z1', 'Z2', 'Z3', 'Z4'];

export interface RunPlan {
  runId: string;
  zone: ZoneId;
  date: string;
  nominalMs: number;
  startedMs: number;
  stops: number;
  solveMs: number;
}

/**
 * The route planner's scheduled runs. Z3 only runs once it is live. Z2 has no background runs
 * from the timeout change onward: the planted incident owns that story, and a background run
 * would either contradict it or fake it.
 */
export function planRuns(rng: Rng): RunPlan[] {
  const out: RunPlan[] = [];
  for (let d = 0; d < DAYS; d++) {
    for (const m of RUN_MINUTES) {
      for (const zone of ZONE_ORDER) {
        const nominalMs = T0 + d * DAY + m * MINUTE;
        if (!zoneLive(zone, nominalMs)) continue;
        if (zone === 'Z2' && nominalMs >= ROUTE_TIMEOUT_MS_AT) continue;
        const startedMs = nominalMs + rng.int(0, 4) * MINUTE + rng.int(0, 59) * 1000;
        const [s0, s1] = STOPS[zone];
        const [m0, m1] = SOLVE[zone];
        out.push({
          runId: `RR-${dateStamp(nominalMs)}-${zone}-${hhmm(nominalMs)}`,
          zone,
          date: isoDate(nominalMs),
          nominalMs,
          startedMs,
          stops: bell(rng, s0, s1),
          solveMs: bell(rng, m0, m1),
        });
      }
    }
  }
  return out;
}

export function routeRunRows(runs: RunPlan[]): Row[] {
  return runs.map((r) => ({
    run_id: r.runId,
    zone_id: r.zone,
    run_date: r.date,
    stops: r.stops,
    solver_status: 'ok',
    solve_ms: r.solveMs,
    started_at: tsOf(r.startedMs),
  }));
}
