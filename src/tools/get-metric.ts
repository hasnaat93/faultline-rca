import { notImplemented } from '../util/stable';
import type { GetMetricArgs } from './schemas';
import type { GetMetricResult, ToolContext } from './types';

/** Handler for get_metric. Work order fills this in; see docs/plan.md 3.6. */
export function getMetric(_input: GetMetricArgs, _ctx: ToolContext): GetMetricResult {
  return notImplemented('get_metric');
}
