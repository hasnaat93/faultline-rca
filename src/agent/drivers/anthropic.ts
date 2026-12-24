import { notImplemented } from '../../util/stable';
import type { Driver } from '../types';

/**
 * Official Anthropic SDK, Messages API, manual tool-use loop (docs/plan.md 3.7). Never run
 * against the live API in this repo; contract-tested against a fake HTTP server. Read the Claude
 * API tool-use reference first. Default model `claude-opus-5-6`, overridable.
 */
export interface AnthropicDriverOptions {
  apiKey?: string;
  model?: string;
  /** Point the SDK at a fake server in tests. */
  baseURL?: string;
  maxTokens?: number;
}

export function createAnthropicDriver(_opts?: AnthropicDriverOptions): Driver {
  return notImplemented('createAnthropicDriver');
}
