import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { getStore } from '@/data/load';
import { connectInProcess } from '@/mcp/client';
import { createHandler, type McpFetchHandler } from '@/mcp/handler';

/**
 * AC7: the agent loop reaches evidence only through an MCP client.
 *  1. Import graph: no module under src/agent/ imports src/tools/, in any form (static, type-only,
 *     re-export, dynamic, require), and none uses a dynamic import the check cannot read.
 *  2. Runtime closure: following value imports from src/agent/, src/tools/ is never reached except
 *     through the src/mcp/ boundary (which the walk does not enter).
 *  3. Call counter: every evidence call made through the client is one tools/call POST that reached
 *     the handler, and nothing else moves the counter.
 * The scanner is also run on a made-up tree of violations, so a scanner that stopped finding
 * things would fail the test.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const posix = (p: string): string => p.split(sep).join('/');

interface Import {
  spec: string;
  kind: 'static' | 'typeonly' | 'reexport' | 'dynamic' | 'require';
}

/** Strips comments so a commented-out import is not counted and a string in a comment is not scanned. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/** Every module specifier a file names, and any dynamic import whose specifier is not a plain string. */
export function findImports(source: string): { imports: Import[]; unreadable: string[] } {
  const src = stripComments(source);
  const imports: Import[] = [];
  const unreadable: string[] = [];
  const add = (spec: string, kind: Import['kind']) => imports.push({ spec, kind });

  for (const m of src.matchAll(/\bimport\s+type\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/g)) add(m[1]!, 'typeonly');
  for (const m of src.matchAll(/\bexport\s+type\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/g)) add(m[1]!, 'typeonly');
  for (const m of src.matchAll(/\bimport\s+(?!type\b)(?:[\w$*{][^;'"]*?\s+from\s*)?['"]([^'"]+)['"]/g)) add(m[1]!, 'static');
  for (const m of src.matchAll(/\bexport\s+(?!type\b)(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s*from\s*['"]([^'"]+)['"]/g)) add(m[1]!, 'reexport');
  for (const m of src.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) add(m[2]!, 'dynamic');
  for (const m of src.matchAll(/\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) add(m[2]!, 'require');
  for (const m of src.matchAll(/\bimport\s*\(\s*(?!['"])([^)]{0,60})/g)) unreadable.push(m[1]!.trim());
  for (const m of src.matchAll(/\brequire\s*\(\s*(?!['"])([^)]{0,60})/g)) unreadable.push(m[1]!.trim());
  return { imports, unreadable };
}

/** Resolves a specifier to a path relative to the repo, or undefined for a package or an unknown file. */
function resolveSpec(fromFile: string, spec: string, exists: (p: string) => boolean): string | undefined {
  let base: string;
  if (spec.startsWith('@/')) base = `src/${spec.slice(2)}`;
  else if (spec.startsWith('.')) base = posix(join(dirname(fromFile), spec));
  else return undefined;
  base = base.replace(/\.(js|mjs)$/, '');
  for (const cand of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base]) {
    if (exists(cand)) return cand;
  }
  // An unresolvable path under src/tools/ still counts as naming src/tools/.
  return base;
}

const isTools = (p: string): boolean => p === 'src/tools' || p.startsWith('src/tools/');
const isMcp = (p: string): boolean => p.startsWith('src/mcp/');

/** The checks, over any file tree (a map of repo-relative path to source). */
export function auditAgentGraph(files: Map<string, string>): { direct: string[]; closure: string[]; unreadable: string[] } {
  const exists = (p: string) => files.has(p);
  const direct: string[] = [];
  const unreadable: string[] = [];
  const agentFiles = [...files.keys()].filter((p) => p.startsWith('src/agent/'));
  for (const f of agentFiles) {
    const { imports, unreadable: u } = findImports(files.get(f)!);
    for (const x of u) unreadable.push(`${f}: ${x}`);
    for (const imp of imports) {
      const target = resolveSpec(f, imp.spec, exists);
      if (target && isTools(target)) direct.push(`${f} -> ${imp.spec} (${imp.kind})`);
    }
  }
  // Runtime closure: value imports only; do not walk into src/mcp/ (that is the allowed door).
  const closure: string[] = [];
  const seen = new Set<string>();
  const queue = agentFiles.map((f) => ({ file: f, via: f }));
  while (queue.length > 0) {
    const { file, via } = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = files.get(file);
    if (source === undefined) continue;
    for (const imp of findImports(source).imports) {
      if (imp.kind === 'typeonly') continue;
      const target = resolveSpec(file, imp.spec, exists);
      if (!target) continue;
      if (isTools(target)) closure.push(`${via} ... ${file} -> ${target}`);
      else if (!isMcp(target)) queue.push({ file: target, via });
    }
  }
  return { direct, closure, unreadable };
}

function readTree(dir: string, out: Map<string, string>): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) readTree(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.set(posix(relative(ROOT, full)), readFileSync(full, 'utf8'));
  }
}

describe('AC7: import graph', () => {
  const files = new Map<string, string>();
  readTree(SRC, files);

  it('finds the agent and tool modules (the check is looking at something)', () => {
    expect([...files.keys()].filter((p) => p.startsWith('src/agent/')).length).toBeGreaterThan(3);
    expect([...files.keys()].filter(isTools).length).toBeGreaterThan(8);
    expect(files.has('src/agent/loop.ts')).toBe(true);
  });

  it('no module under src/agent/ imports src/tools/ in any form', () => {
    expect(auditAgentGraph(files).direct).toEqual([]);
  });

  it('src/tools/ is not reachable from src/agent/ by value imports, except through src/mcp/', () => {
    expect(auditAgentGraph(files).closure).toEqual([]);
  });

  it('no module under src/agent/ uses a dynamic import or require the check cannot read', () => {
    expect(auditAgentGraph(files).unreadable).toEqual([]);
  });

  it('the loop reaches evidence through the MCP client type only', () => {
    const loop = findImports(files.get('src/agent/loop.ts')!).imports;
    expect(loop.some((i) => /mcp\/client$/.test(i.spec))).toBe(true);
  });
});

describe('AC7: the scanner finds violations (negative control on a made-up tree)', () => {
  const tree = (agentSource: string, extra: Record<string, string> = {}) =>
    new Map<string, string>([
      ['src/agent/a.ts', agentSource],
      ['src/tools/registry.ts', 'export const x = 1;'],
      ['src/tools/other.ts', 'export const y = 1;'],
      ['src/util/u.ts', "import { x } from '../tools/registry';"],
      ['src/mcp/client.ts', "import { x } from '../tools/registry';"],
      ...Object.entries(extra),
    ]);

  const direct: Array<[string, string]> = [
    ['relative static', "import { x } from '../tools/registry';"],
    ['alias static', "import { x } from '@/tools/registry';"],
    ['type only', "import type { T } from '@/tools/registry';"],
    ['side effect', "import '../tools/registry';"],
    ['re-export star', "export * from '../tools/registry';"],
    ['re-export names', "export { x } from '@/tools/other';"],
    ['dynamic', "const m = await import('../tools/registry');"],
    ['dynamic alias', 'const m = await import("@/tools/registry");'],
    ['require', "const m = require('../tools/registry');"],
    ['multi-line import', "import {\n  x,\n  y,\n} from '../tools/registry';"],
    ['default import', "import tools from '../tools/registry';"],
    ['namespace import', "import * as t from '@/tools/registry';"],
    ['js extension', "import { x } from '../tools/registry.js';"],
    ['directory style', "import { x } from '@/tools/registry.ts';"],
  ];
  it.each(direct)('catches %s', (_name, source) => {
    expect(auditAgentGraph(tree(source)).direct.length).toBeGreaterThan(0);
  });

  it('catches a dynamic import with a computed specifier as unreadable', () => {
    expect(auditAgentGraph(tree("const p = '../tools/' + 'registry'; await import(p);")).unreadable.length).toBe(1);
    expect(auditAgentGraph(tree('await import(`../tools/${name}`);')).unreadable.length).toBe(1);
  });

  it('catches a chain through a helper outside src/mcp/', () => {
    const t = tree("import { h } from '../util/u';");
    const r = auditAgentGraph(t);
    expect(r.direct).toEqual([]);
    expect(r.closure.length).toBe(1);
  });

  it('allows the MCP door (value import of src/mcp/client) and ignores comments and strings', () => {
    const ok = auditAgentGraph(tree("import { connectInProcess } from '../mcp/client';\n// import { x } from '../tools/registry';\n/* import '@/tools/x' */\nconst s = 'not an import';"));
    expect(ok.direct).toEqual([]);
    expect(ok.closure).toEqual([]);
    expect(ok.unreadable).toEqual([]);
  });

  it('does not flag packages or lookalike names', () => {
    const ok = auditAgentGraph(tree("import z from 'zod';\nimport { a } from './tools-list';", { 'src/agent/tools-list.ts': 'export const a = 1;' }));
    expect(ok.direct).toEqual([]);
  });
});

describe('AC7: every evidence call goes through the transport', () => {
  const store = getStore();
  const calls: Array<{ caller: string; method?: string }> = [];
  const inner = createHandler(store);
  // A counting wrapper at the handler door: what reaches it is what crossed the transport.
  const handler: McpFetchHandler = {
    fetch: inner.fetch,
    close: inner.close,
    async fetchAs(caller, request) {
      let method: string | undefined;
      if (request.method === 'POST') {
        try {
          method = ((await request.clone().json()) as { method?: string }).method;
        } catch {
          method = undefined;
        }
      }
      calls.push({ caller, method });
      return inner.fetchAs(caller, request);
    },
  };
  afterAll(() => inner.close());

  it('callCount rises by exactly one per call, and each call is one tools/call POST at the handler', async () => {
    const client = await connectInProcess(store, { caller: 'orchestrator', handler });
    try {
      expect(client.callCount).toBe(0);
      const toolCallsAtHandler = () => calls.filter((c) => c.method === 'tools/call').length;
      const base = toolCallsAtHandler();

      await client.listTools();
      expect(client.callCount).toBe(0);
      expect(toolCallsAtHandler()).toBe(base);

      const names: Array<[string, unknown]> = [
        ['list_sources', {}],
        ['search_docs', { query: 'capacity profile' }],
        ['search_logs', { from: '2026-03-14T06:00:00Z', to: '2026-03-14T07:00:00Z', limit: 2 }],
        ['get_evidence', { id: 'LOG-999999' }], // not found: still a round trip
        ['search_logs', { from: 'bad' }], // invalid: still a round trip
      ];
      let expected = 0;
      for (const [name, args] of names) {
        await client.callTool(name, args);
        expected += 1;
        expect(client.callCount, name).toBe(expected);
        expect(toolCallsAtHandler() - base, name).toBe(expected);
      }
      // A call refused before the wire (not an object) never reaches the transport and is not counted.
      await client.callTool('list_sources', 42);
      expect(client.callCount).toBe(expected);
      expect(toolCallsAtHandler() - base).toBe(expected);
      // Every handler hit carried this client's role.
      expect(new Set(calls.map((c) => c.caller))).toEqual(new Set(['orchestrator']));
    } finally {
      await client.close();
    }
  });

  it('two clients keep separate counters', async () => {
    const a = await connectInProcess(store, { caller: 'orchestrator', handler });
    const b = await connectInProcess(store, { caller: 'reviewer', handler });
    try {
      await a.callTool('list_sources', {});
      await a.callTool('list_sources', {});
      await b.callTool('list_sources', {});
      expect(a.callCount).toBe(2);
      expect(b.callCount).toBe(1);
    } finally {
      await a.close();
      await b.close();
    }
  });
});
