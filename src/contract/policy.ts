import { getToolDef, ROLE_TOOLS } from './registry';
import type { Caller } from './types';

/**
 * One policy table, enforced in the loop before any call and again in the MCP server.
 * `ROLE_TOOLS` in registry.ts is the allowlist; this turns it into a decision.
 * Input-level policy that needs the schemas of the tables (a denied column such as
 * `drivers.contact_ref`) lives in `src/tools/policy.ts`, server side only.
 */
export interface PolicyDecision {
  allowed: boolean;
  /** Why it was denied, in words that are safe to show a model or a visitor. */
  reason?: string;
}

/** Is `caller` allowed to call tool `name`? Unknown tools are denied. */
export function decide(caller: Caller, toolName: string): PolicyDecision {
  if (!getToolDef(toolName)) return { allowed: false, reason: `Policy: unknown tool "${toolName}"` };
  if (!(ROLE_TOOLS[caller] as readonly string[]).includes(toolName)) {
    return { allowed: false, reason: `Policy: tool "${toolName}" is not available to ${caller}` };
  }
  return { allowed: true };
}
