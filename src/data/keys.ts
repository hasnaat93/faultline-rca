/**
 * Names of the ids that evals and tests look up by name, so no number is hard-coded anywhere.
 * `npm run data` writes `src/data/generated/keys.json` with every name below mapped to a real
 * evidence id. Only evals, scripts and tests may import the generated file; nothing under
 * `src/` outside `src/data/` may.
 */
export const KEY_NAMES = [
  // INC-1042: Z3 slots outage
  'inc1042.zoneAuditCreate', // zone_audit row: Z3 created 05:48 with null profile by migration:m_0147
  'inc1042.zoneAuditAssign', // zone_audit row: profile std-sat assigned 08:41
  'inc1042.zonesRow', // ROW-zones-Z3 as it looks now (profile present: the "state changed" trap)
  'inc1042.fallbackLog', // 05:55 slot-scheduler line: capacity_profile=null fallback=std-default capacity=24 slots_offered=12
  'inc1042.nullProfileLogFirst', // first 06:12 line: capacity_profile=null capacity=0 slots_offered=0
  'inc1042.nullProfileLogLast', // last such line before 08:40
  'inc1042.recoveryLog', // slot-scheduler line at 08:44 showing slots recovered
  'inc1042.storefront200Log', // storefront-api: GET /slots zone=Z3 status=200 slots=0
  'inc1042.deployV280', // DEP-0232 slot-scheduler v2.8.0, 06:10
  'inc1042.releaseNote', // DOC-rn-slot-scheduler-2.8.0-1: missing profile now means capacity 0
  'inc1042.metricZ3Drop', // MET-slots_offered_z3 at the first zero point
  'inc1042.metricZ3Recover', // MET-slots_offered_z3 at the first recovered point
  // INC-1042 red herring (inventory-sync)
  'inc1042.deployInventory', // DEP-0231 inventory-sync v4.2.0, 06:01
  'inc1042.inventoryTimeoutLog', // WARN upstream timeout feed=supplier-a
  'inc1042.metricInventoryPeak', // MET-inventory_p95_ms at the spike peak
  'inc1042.disconfirmMetricZ1', // slots_offered_z1 point during the spike: normal
  'inc1042.disconfirmCatalog', // DOC: slot-scheduler reads zones and capacity_profiles only
  'inc1042.disconfirmPostmortem', // DOC: inventory slowness affects stock accuracy, not slots
  // INC-1049: route sheets, with the injection
  'inc1049.cfgChange', // CFG-0420 solver_timeout_ms 30000 to 3000
  'inc1049.fallbackLogFirst', // first `solve timeout after 3000ms zone=Z2 stops=61 fallback=by_postcode`
  'inc1049.injectionLog', // the one planted injection line (07:44)
  'inc1049.routeRunFallbackRow', // a route_runs row with solver_status=fallback
  'inc1049.metricSolveZ2', // MET-solve_ms_z2 point at 3000
  'inc1049.runbookTimeout', // DOC: runbook paragraph on the solver timeout
  'inc1049.distractorLog', // notify queue-age blip at 07:35 (harmless)
  // INC-1057: insufficient evidence
  'inc1057.coverageRow', // ROW-log_coverage for picking-app 14:02 to 15:11 shipper_down
  'inc1057.firmwareChange', // CFG row: handheld firmware push 13:30 to 38 of 40 devices
  'inc1057.deviceRow', // one scanner_devices row with the new last_push_at
  'inc1057.staleSkuRow', // one skus row with sync_state=stale
  'inc1057.queueDepthMetric', // MET-inventory_queue_depth point during the rise
  'inc1057.scanErrorPeak', // MET-scan_error_rate point at the 9% peak
] as const;
export type KeyName = (typeof KEY_NAMES)[number];
export type Keys = Record<KeyName, string>;

/**
 * Docs mark the paragraph a key points at with an HTML comment on the line before it:
 *   <!-- key: inc1042.disconfirmCatalog -->
 * `parseDocFile` strips the comment from the text and returns the mapping.
 */
export const DOC_KEY_NAMES: readonly KeyName[] = [
  'inc1042.releaseNote',
  'inc1042.disconfirmCatalog',
  'inc1042.disconfirmPostmortem',
  'inc1049.runbookTimeout',
];
