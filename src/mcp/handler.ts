import { notImplemented } from '../util/stable';
import type { Store } from '../data/store';

/** The `fetch(Request) => Response` handler: stateless, JSON responses only (no SSE), POST only (GET and DELETE give 405 with `Allow: POST`), Origin checked against the host when present. */
export interface McpFetchHandler {
  fetch(request: Request): Promise<Response>;
}

export function createHandler(_store: Store): McpFetchHandler {
  return notImplemented('createHandler');
}
