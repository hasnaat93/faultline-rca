import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { readFileSync } from 'node:fs';
import { EVIDENCE_TOOL_NAMES } from '@/contract/registry';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('AC6 over stdio: the same nine tools', () => {
  it('.mcp.json starts the server with node and --import tsx, never a .cmd shim', () => {
    const cfg = JSON.parse(readFileSync(resolve(ROOT, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, { command: string; args: string[] }> };
    const s = cfg.mcpServers.faultline!;
    expect(s.command).toBe('node');
    expect(s.args).toEqual(['--import', 'tsx', 'src/mcp/stdio.ts']);
    expect(JSON.stringify(cfg)).not.toMatch(/\.cmd|npx/);
  });

  it('a real stdio client lists the nine read-only tools and calls one', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/mcp/stdio.ts'],
      cwd: ROOT,
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    const client = new Client({ name: 'stdio-test', version: '0.0.1' }, { capabilities: {} });
    const pids = new Set<number>();
    try {
      await client.connect(transport);
      if (transport.pid) pids.add(transport.pid);

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...EVIDENCE_TOOL_NAMES].sort());
      for (const t of tools) {
        expect(t.annotations?.readOnlyHint, t.name).toBe(true);
        expect((t.inputSchema as Record<string, unknown>).additionalProperties, t.name).toBe(false);
      }

      const ok = await client.callTool({ name: 'list_sources', arguments: {} });
      expect(ok.isError).not.toBe(true);
      const body = JSON.parse((ok.content as Array<{ text: string }>)[0]!.text) as { series: string[] };
      expect(body.series.length).toBeGreaterThan(0);

      const bad = await client.callTool({ name: 'search_logs', arguments: { from: 'nope', to: 'nope' } });
      expect(bad.isError).toBe(true);
      expect((bad.content as Array<{ text: string }>)[0]!.text).toContain('invalid_input');
      // stdout carried protocol only: a stray log line would have broken the parse above, and nothing is an error on stderr.
      expect(stderr).not.toMatch(/error/i);
    } finally {
      await client.close().catch(() => undefined);
      // Belt and braces: kill the child by its own pid if the close did not end it.
      for (const pid of pids) {
        if (alive(pid)) {
          try {
            process.kill(pid);
          } catch {
            /* already gone */
          }
        }
      }
    }
    for (const pid of pids) {
      await new Promise((r) => setTimeout(r, 200));
      expect(alive(pid), `child ${pid} still running`).toBe(false);
    }
  }, 60_000);
});
