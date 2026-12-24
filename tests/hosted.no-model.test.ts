import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * AC18, hosted half: no model is reachable from the hosted code and it reads no environment.
 * The walk follows every import (relative, `@/`, `@rec`, `export ... from`, side-effect and
 * dynamic `import()`) from each file under `src/app/` to everything it can pull into a bundle.
 * Type-only imports are erased by the compiler and do not count in the transitive walk; in the
 * hosted files themselves they are forbidden too.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

type Files = { has(path: string): boolean; read(path: string): string };
const realFiles: Files = {
  has: (p) => existsSync(p) && statSync(p).isFile(),
  read: (p) => readFileSync(p, 'utf8'),
};

const EXTS = ['.ts', '.tsx', '.mts', '.js', '.json'];

interface Edge {
  spec: string;
  typeOnly: boolean;
}

/** Strips comments but keeps strings, so a path inside a comment is not an import. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

function importsOf(src: string): Edge[] {
  const code = stripComments(src);
  const out: Edge[] = [];
  // import x from 'a'; import {x} from 'a'; import 'a'; export {x} from 'a'; export * from 'a'
  const stat = /\b(import|export)\s+(type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?['"]([^'"\n]+)['"]/g;
  for (const m of code.matchAll(stat)) {
    // `export type { X } from` and `import type` are type-only.
    out.push({ spec: m[3]!, typeOnly: m[2] !== undefined });
  }
  for (const m of code.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g)) out.push({ spec: m[1]!, typeOnly: false });
  return out;
}

function resolveSpec(spec: string, from: string, files: Files, root: string): { file: string } | { external: string } {
  let base: string | undefined;
  if (spec.startsWith('@/')) base = join(root, 'src', spec.slice(2));
  else if (spec === '@rec') base = join(root, 'recordings', 'index');
  else if (spec.startsWith('.')) base = resolve(dirname(from), spec);
  if (base === undefined) return { external: spec };
  const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => join(base, 'index' + e))];
  const hit = candidates.find((c) => files.has(c));
  // An unresolvable internal path is reported as external text so it still shows in the result.
  return hit ? { file: hit } : { external: `unresolved:${spec}` };
}

interface Walk {
  files: Set<string>;
  externals: Set<string>;
  /** Which file first imported each reached file or external, for the failure message. */
  via: Map<string, string>;
}

function walk(roots: string[], files: Files, root: string): Walk {
  const seen = new Set<string>();
  const externals = new Set<string>();
  const via = new Map<string, string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    if (f.endsWith('.json')) continue;
    for (const e of importsOf(files.read(f))) {
      if (e.typeOnly) continue;
      const r = resolveSpec(e.spec, f, files, root);
      if ('file' in r) {
        if (!via.has(r.file)) via.set(r.file, f);
        stack.push(r.file);
      } else {
        externals.add(r.external);
        if (!via.has(r.external)) via.set(r.external, f);
      }
    }
  }
  return { files: seen, externals, via };
}

const FORBIDDEN_FILES = ['src/agent/drivers/anthropic.ts', 'src/agent/drivers/claude-code.ts'];
const FORBIDDEN_EXTERNALS = (s: string): boolean => s === '@anthropic-ai/sdk' || s.startsWith('@anthropic-ai/') || /^(node:)?child_process$/.test(s);
const ENV_USE = /\bprocess\s*(?:\.\s*env\b|\[\s*['"]env['"]\s*\])|\bimport\.meta\.env\b|\bDeno\.env\b/;

/** Problems found for a set of roots: forbidden drivers or packages anywhere in the walk, env reads in any walked source under src/. */
function violations(roots: string[], files: Files, root: string): string[] {
  const w = walk(roots, files, root);
  const out: string[] = [];
  const rel = (p: string): string => relative(root, p).split(sep).join('/');
  for (const f of w.files) {
    if (FORBIDDEN_FILES.includes(rel(f))) out.push(`${rel(f)} is reachable (first imported by ${rel(w.via.get(f) ?? '?')})`);
  }
  for (const x of w.externals) {
    if (FORBIDDEN_EXTERNALS(x)) out.push(`package ${x} is reachable (imported by ${rel(w.via.get(x) ?? '?')})`);
    if (x.startsWith('unresolved:')) out.push(`could not resolve ${x.slice(11)} (imported by ${rel(w.via.get(x) ?? '?')})`);
  }
  for (const f of w.files) {
    if (!rel(f).startsWith('src/') || f.endsWith('.json')) continue;
    if (ENV_USE.test(stripComments(files.read(f)))) out.push(`${rel(f)} reads the environment`);
  }
  return out;
}

function listSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) listSources(p, acc);
    else if (/\.(ts|tsx)$/.test(name)) acc.push(p);
  }
  return acc;
}

describe('the hosted code cannot reach a model', () => {
  const appFiles = listSources(join(ROOT, 'src', 'app'));
  const mcpFiles = listSources(join(ROOT, 'src', 'mcp'));

  it('has hosted files to check', () => {
    expect(appFiles.some((f) => f.endsWith(join('api', 'replay', 'route.ts')))).toBe(true);
    expect(appFiles.some((f) => f.endsWith(join('api', 'mcp', 'route.ts')))).toBe(true);
    expect(mcpFiles.length).toBeGreaterThan(0);
  });

  it('nothing reachable from src/app imports a model driver, the Anthropic SDK or child_process', () => {
    expect(violations(appFiles, realFiles, ROOT)).toEqual([]);
  });

  it('nothing under src/mcp imports a model driver or the Anthropic SDK, even as a type', () => {
    for (const f of mcpFiles) {
      for (const e of importsOf(realFiles.read(f))) {
        expect(e.spec, relative(ROOT, f)).not.toMatch(/anthropic|claude-code/);
      }
    }
    expect(violations(mcpFiles, realFiles, ROOT)).toEqual([]);
  });

  it('nothing under src/app imports a model driver, even as a type', () => {
    for (const f of appFiles) {
      for (const e of importsOf(realFiles.read(f))) {
        expect(e.spec, relative(ROOT, f)).not.toMatch(/anthropic|claude-code/);
      }
    }
  });

  it('no hosted source reads process.env or import.meta.env', () => {
    const w = walk([...appFiles, ...mcpFiles], realFiles, ROOT);
    const reading = [...w.files].filter((f) => relative(ROOT, f).startsWith('src') && !f.endsWith('.json') && ENV_USE.test(stripComments(realFiles.read(f))));
    expect(reading.map((f) => relative(ROOT, f))).toEqual([]);
  });
});

describe('the import walker itself', () => {
  const R = join(ROOT, 'virtual');
  const mem = (tree: Record<string, string>): Files => {
    const abs = new Map(Object.entries(tree).map(([k, v]) => [join(R, k), v]));
    return { has: (p) => abs.has(p), read: (p) => abs.get(p)! };
  };

  it('finds the known edges in the real tree', () => {
    const w = walk([join(ROOT, 'src/app/api/check/route.ts')], realFiles, ROOT);
    const rel = new Set([...w.files].map((f) => relative(ROOT, f).split(sep).join('/')));
    expect(rel.has('src/rca/checker.ts')).toBe(true);
    expect(rel.has('src/data/generated/dataset.json')).toBe(true);
    expect(rel.has('src/data/db.ts')).toBe(true);
    expect(w.externals.has('zod')).toBe(true);
    // The loop is reached from the replay route, which is how the replay can run at all.
    const replay = walk([join(ROOT, 'src/app/api/replay/route.ts')], realFiles, ROOT);
    expect([...replay.files].some((f) => f.endsWith(join('src', 'agent', 'loop.ts')))).toBe(true);
  });

  it('follows static, re-export, side-effect, alias and dynamic imports and ignores comments', () => {
    const files = mem({
      'src/app/a.ts': "import { x } from './b'; export * from '@/lib/c'; import './d';\nconst m = await import('@/lib/e');\n// import '@/lib/never'\n/* import '@/lib/never2' */",
      'src/app/b.ts': "export const x = 1;",
      'src/lib/c.ts': "export { y } from './f';",
      'src/app/d.ts': '',
      'src/lib/e.ts': "const s = require('node:child_process');",
      'src/lib/f.ts': 'export const y = 2;',
      'src/lib/never.ts': '',
    });
    const w = walk([join(R, 'src/app/a.ts')], files, R);
    const rel = [...w.files].map((f) => relative(R, f).split(sep).join('/')).sort();
    expect(rel).toEqual(['src/app/a.ts', 'src/app/b.ts', 'src/app/d.ts', 'src/lib/c.ts', 'src/lib/e.ts', 'src/lib/f.ts']);
    expect(w.externals.has('node:child_process')).toBe(true);
  });

  it('detects a driver reached through each kind of import', () => {
    const driver = { 'src/agent/drivers/anthropic.ts': "import Anthropic from '@anthropic-ai/sdk';" };
    const shapes: Record<string, string> = {
      static: "import { d } from '@/agent/drivers/anthropic';",
      relative: "import { d } from '../agent/drivers/anthropic';",
      reexport: "export { d } from '@/agent/drivers/anthropic';",
      star: "export * from '../agent/drivers/anthropic';",
      sideEffect: "import '@/agent/drivers/anthropic';",
      dynamic: "const m = await import('@/agent/drivers/anthropic');",
    };
    for (const [name, line] of Object.entries(shapes)) {
      const files = mem({ 'src/app/x.ts': "import './mid';", 'src/app/mid.ts': line, ...driver });
      const v = violations([join(R, 'src/app/x.ts')], files, R);
      expect(v.some((m) => m.includes('src/agent/drivers/anthropic.ts')), name).toBe(true);
      expect(v.some((m) => m.includes('@anthropic-ai/sdk')), name).toBe(true);
    }
    const cc = mem({ 'src/app/x.ts': "import '@/agent/drivers/claude-code';", 'src/agent/drivers/claude-code.ts': "import { spawn } from 'node:child_process';" });
    expect(violations([join(R, 'src/app/x.ts')], cc, R).length).toBeGreaterThanOrEqual(2);
  });

  it('detects an environment read, but not one in a comment or a type-only import', () => {
    const bad = mem({ 'src/app/x.ts': "import { k } from '@/lib/k';", 'src/lib/k.ts': 'export const k = process.env.KEY;' });
    expect(violations([join(R, 'src/app/x.ts')], bad, R)).toEqual(['src/lib/k.ts reads the environment']);
    const bracket = mem({ 'src/app/x.ts': "export const k = process['env'].KEY;" });
    expect(violations([join(R, 'src/app/x.ts')], bracket, R)).toHaveLength(1);
    const meta = mem({ 'src/app/x.ts': 'export const k = import.meta.env.KEY;' });
    expect(violations([join(R, 'src/app/x.ts')], meta, R)).toHaveLength(1);
    const ok = mem({
      'src/app/x.ts': "import type { D } from '@/agent/drivers/anthropic';\n// reads process.env elsewhere\nexport const a = 1;",
      'src/agent/drivers/anthropic.ts': 'export const d = process.env.KEY;',
    });
    expect(violations([join(R, 'src/app/x.ts')], ok, R)).toEqual([]);
  });

  it('reports an import it cannot resolve instead of passing silently', () => {
    const files = mem({ 'src/app/x.ts': "import { z } from '@/lib/missing';" });
    expect(violations([join(R, 'src/app/x.ts')], files, R)).toEqual(['could not resolve @/lib/missing (imported by src/app/x.ts)']);
  });
});
