import { sha256Hex, stableStringify } from '../util/stable';
import { systemPromptFor, toolsFor } from './roles';

/** Hash of a tool result text, as stored in recordings and compared by the replay driver. */
export function hashResult(text: string): string {
  return sha256Hex(text);
}

function toolSpecJson(): string {
  return stableStringify({ orchestrator: toolsFor('orchestrator'), reviewer: toolsFor('reviewer') });
}

/** SHA-256 over the two role prompts plus the tool-spec JSON. Recorded with every step. */
export function promptHash(): string {
  return sha256Hex(
    stableStringify({
      orchestrator: systemPromptFor('orchestrator'),
      reviewer: systemPromptFor('reviewer'),
      tools: toolSpecJson(),
    }),
  );
}

/** SHA-256 over the tool specs alone (names, descriptions, JSON schemas) of both roles. */
export function toolSpecHash(): string {
  return sha256Hex(toolSpecJson());
}
