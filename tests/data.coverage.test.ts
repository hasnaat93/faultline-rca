import { describe, expect, it } from 'vitest';
import { generateDataset } from '@/data/generate';
import { SERVICE_SERIES } from '@/data/gen/anchors';
import { METRIC_POINTS, metricTs, parseTs } from '@/util/time';

/** Every row of log_coverage, including the planted INC-1057 one, after the scenario's patches. */
describe('log_coverage rows against the final dataset', () => {
  const { dataset } = generateDataset();
  const rows = dataset.tables.log_coverage;

  it('has no log line and no metric point for the service inside any gap', () => {
    expect(rows.length).toBeGreaterThanOrEqual(13);
    for (const r of rows) {
      const from = String(r.from_ts);
      const to = String(r.to_ts);
      const service = r.service as keyof typeof SERVICE_SERIES;
      expect(dataset.logs.filter((l) => l.service === service && l.ts >= from && l.ts <= to), String(r.coverage_id)).toEqual([]);
      for (const s of SERVICE_SERIES[service]) {
        for (let i = 0; i < METRIC_POINTS; i++) {
          const t = parseTs(metricTs(i));
          if (t >= parseTs(from) && t <= parseTs(to)) expect(dataset.metrics[s][i], `${r.coverage_id} ${s} ${metricTs(i)}`).toBeNull();
        }
      }
    }
  });
});
