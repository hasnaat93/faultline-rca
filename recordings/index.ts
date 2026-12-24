import type { Recording, RunId } from '../src/agent/recording';

/**
 * Recordings are imported STATICALLY (`import r1 from './run-r1.json'`), never read with fs at
 * runtime: Vercel's file tracing only includes files that are imported. The recording work order
 * replaces this empty map with the static imports once the files exist.
 */
export const RECORDINGS: Partial<Record<RunId, Recording>> = {};
