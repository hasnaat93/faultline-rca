import { notImplemented } from '../util/stable';
import type { Role, ToolSpecForDriver } from './types';

/** System prompt and tool specs per role, built from `prompts/` and `specsForRole`. */
export function systemPromptFor(_role: Role): string {
  return notImplemented('systemPromptFor');
}

export function toolsFor(_role: Role): ToolSpecForDriver[] {
  return notImplemented('toolsFor');
}
