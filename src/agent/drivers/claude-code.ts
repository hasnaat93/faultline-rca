import { notImplemented } from '../../util/stable';
import type { Driver } from '../types';

/**
 * One headless `claude -p` call per model step (docs/plan.md 3.7, RULES in the work order):
 * `--tools "" --setting-sources "" --strict-mcp-config --disable-slash-commands
 * --no-session-persistence --json-schema ... --output-format json`, prompt on stdin, CLAUDECODE
 * unset for the child, empty temp dir as cwd, spawned without a shell, `.structured_output` read.
 */
export interface ClaudeCodeDriverOptions {
  model?: string;
  effort?: 'low' | 'medium' | 'high';
  /** Executable to spawn. Tests point it at `tests/fake-claude.mjs` through PATH or this option. */
  claudeBin?: string;
  maxBudgetUsdPerCall?: number;
}

export function createClaudeCodeDriver(_opts?: ClaudeCodeDriverOptions): Driver {
  return notImplemented('createClaudeCodeDriver');
}
