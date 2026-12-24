import { notImplemented } from '../util/stable';
import type { Caller } from './types';

/**
 * One policy table, enforced in the loop before any call and again in the MCP server.
 * `ROLE_TOOLS` in registry.ts is the allowlist; this file turns it into decisions.
 */
export interface PolicyDecision {
  allowed: boolean;
  /** Why it was denied, in words that are safe to show a model or a visitor. */
  reason?: string;
}

/** Is `caller` allowed to call tool `name`? Unknown tools are denied. */
export function decide(_caller: Caller, _toolName: string): PolicyDecision {
  return notImplemented('decide');
}

/** Input-level policy that a schema cannot express, such as a denied column (`drivers.contact_ref`). Returns a denial or null. */
export function checkInputPolicy(_toolName: string, _input: unknown): PolicyDecision | null {
  return notImplemented('checkInputPolicy');
}
