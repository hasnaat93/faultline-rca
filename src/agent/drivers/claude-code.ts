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
  /**
   * What to spawn, without a shell. Default `{ command: 'claude' }` (on Windows `claude.exe`).
   * Tests use `{ command: process.execPath, args: ['tests/fake-claude.mjs'] }`: the args come
   * first, then the real flags.
   */
  claude?: { command: string; args?: string[] };
  maxBudgetUsdPerCall?: number;
}

export function createClaudeCodeDriver(_opts?: ClaudeCodeDriverOptions): Driver {
  return notImplemented('createClaudeCodeDriver');
}
