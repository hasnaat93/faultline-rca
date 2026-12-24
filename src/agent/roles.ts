import { specsForRole } from '../contract/registry';
import { ORCHESTRATOR_PROMPT } from './prompts/orchestrator';
import { REVIEWER_PROMPT } from './prompts/reviewer';
import type { Role, ToolSpecForDriver } from './types';

/** System prompt and tool specs per role, built from `prompts/` and `specsForRole`. */
export function systemPromptFor(role: Role): string {
  return role === 'orchestrator' ? ORCHESTRATOR_PROMPT : REVIEWER_PROMPT;
}

/** The tools one role may see (evidence tools plus its own terminal tool), in the registry's fixed order. */
export function toolsFor(role: Role): ToolSpecForDriver[] {
  return specsForRole(role);
}
