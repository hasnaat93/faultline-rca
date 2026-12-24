import { notImplemented } from '../../util/stable';
import type { Recording } from '../recording';
import type { Divergence, Driver } from '../types';

/**
 * Returns recorded model decisions keyed by global `seq`. Checks the role matches; after each
 * tool result compares its hash with the recorded hash. A mismatch sets `diverged` and every
 * later step is flagged, but replay continues. A missing step or a role mismatch throws
 * `DriverError('diverged_unrecoverable')`.
 */
export interface ReplayDriver extends Driver {
  readonly name: 'replay';
  readonly divergence: Divergence | null;
}

export function createReplayDriver(_recording: Recording): ReplayDriver {
  return notImplemented('createReplayDriver');
}
