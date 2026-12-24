import { pathToFileURL } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { getStore } from '../data/load';
import { buildServer } from './server';

/**
 * The same nine read-only evidence tools over stdio, for Claude Code (see `.mcp.json`).
 * It is always the `public` role: a process started by a tool config has no way to ask for more.
 * stdout carries the protocol only; anything for a human goes to stderr.
 */
export function startStdio(): { close(): Promise<void> } {
  const store = getStore();
  return serveStdio(() => buildServer(store, 'public'), {
    onerror: (e) => process.stderr.write(`faultline mcp: ${e.message}\n`),
  });
}

// Run when started as `node --import tsx src/mcp/stdio.ts`, not when imported.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startStdio();
}
