import { sha256Hex } from '../util/stable';
import { notImplemented } from '../util/stable';

/** Hash of a tool result text, as stored in recordings and compared by the replay driver. */
export function hashResult(text: string): string {
  return sha256Hex(text);
}

/** SHA-256 over the two role prompts plus the tool-spec JSON. Recorded with every step. */
export function promptHash(): string {
  return notImplemented('promptHash');
}

/** SHA-256 over the tool specs alone (names, descriptions, JSON schemas). */
export function toolSpecHash(): string {
  return notImplemented('toolSpecHash');
}
