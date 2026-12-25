import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORDINGS } from '@rec';
import { describe, expect, it } from 'vitest';

/**
 * AC18, build half. Runs against the output of `next build`:
 *   npx next build && npx vitest run tests/build.trace.test.ts
 * With no production build it skips, with the reason in the test name. Set REQUIRE_BUILD=1 (CI
 * does after the build step) and a missing build fails instead of skipping.
 *
 * What it proves: Vercel deploys a route with the files its `.nft.json` lists. Turbopack inlines
 * a statically imported JSON file into a server chunk, so the JSON files are not listed
 * themselves (docs/design.md, foundation checks). The test therefore looks for text that only the
 * dataset (and each recording) contains inside the chunks that the route's trace lists. If the
 * dataset or a recording were read with `fs` at runtime instead of imported, its text would not be
 * in any listed chunk and this fails.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NEXT_SERVER = join(ROOT, '.next', 'server');

/** `recordings`: the route imports `@rec`, so its trace must carry them. `dataset`: it builds the store. /api/runs lists recordings only; /api/mcp serves the dataset only. */
const ROUTES = [
  { route: '/api/replay', entry: join(NEXT_SERVER, 'app', 'api', 'replay', 'route.js'), recordings: true, dataset: true },
  { route: '/api/runs', entry: join(NEXT_SERVER, 'app', 'api', 'runs', 'route.js'), recordings: true, dataset: false },
  { route: '/api/check', entry: join(NEXT_SERVER, 'app', 'api', 'check', 'route.js'), recordings: true, dataset: true },
  { route: '/api/mcp', entry: join(NEXT_SERVER, 'app', 'api', 'mcp', 'route.js'), recordings: false, dataset: true },
] as const;
const nftOf = (entry: string): string => `${entry}.nft.json`;

const built = ROUTES.every((r) => existsSync(nftOf(r.entry)));
const required = process.env.REQUIRE_BUILD !== undefined && process.env.REQUIRE_BUILD !== '' && process.env.REQUIRE_BUILD !== '0';
const SKIP_REASON =
  'SKIPPED: no production build output (.next/server/app/api/<route>/route.js.nft.json is missing). Run `npx next build` first, or set REQUIRE_BUILD=1 to fail instead of skip.';

/** Files a route's trace lists, plus the route entry itself, as absolute paths that exist. */
function tracedFiles(entry: string): string[] {
  const nft = JSON.parse(readFileSync(nftOf(entry), 'utf8')) as { files?: unknown };
  if (!Array.isArray(nft.files)) throw new Error(`${relative(ROOT, nftOf(entry))} has no files list`);
  const out = new Set<string>([entry]);
  for (const f of nft.files) {
    if (typeof f !== 'string') continue;
    const abs = resolve(dirname(nftOf(entry)), f);
    if (abs.endsWith('.js') && abs.startsWith(NEXT_SERVER) && existsSync(abs) && statSync(abs).isFile()) out.add(abs);
  }
  return [...out].sort();
}

function chunkText(files: readonly string[]): string {
  return files.map((f) => readFileSync(f, 'utf8')).join('\n');
}

/** Chunk text with the backslash escapes of an inlined JSON string removed, so `\"run_id\":\"R1\"` reads as `"run_id":"R1"`. */
function unescaped(text: string): string {
  return text.replace(/\\(["'])/g, '$1').replace(/\\\\/g, '\\');
}

function jsonField(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function hasRunId(text: string, runId: string): boolean {
  return new RegExp(`["']?run_id["']?\\s*:\\s*["']${runId}["']`).test(unescaped(text));
}

const NOTE = ((): string | undefined => {
  const p = join(ROOT, 'src', 'data', 'generated', 'dataset.json');
  if (!existsSync(p)) return undefined;
  const meta = (jsonField(p) as { meta?: { note?: unknown } }).meta;
  return typeof meta?.note === 'string' ? meta.note : undefined;
})();

describe('build trace (AC18)', () => {
  if (!built && !required) {
    it.skip(SKIP_REASON, () => undefined);
    return;
  }
  if (!built) {
    it('requires a production build', () => {
      throw new Error(`REQUIRE_BUILD is set but there is no build output. ${SKIP_REASON}`);
    });
    return;
  }

  it('the dataset has a marker to look for', () => {
    expect(NOTE, 'src/data/generated/dataset.json meta.note (run npm run data)').toBeTruthy();
    expect(NOTE!.length).toBeGreaterThan(20);
  });

  describe.each(ROUTES)('route $route', ({ entry, recordings, dataset }) => {
    const files = tracedFiles(entry);

    it('lists at least one server chunk in its trace', () => {
      const chunks = files.filter((f) => f !== entry);
      expect(chunks.length, `files traced for ${relative(ROOT, entry)}: ${files.map((f) => relative(NEXT_SERVER, f)).join(', ')}`).toBeGreaterThan(0);
    });

    it.runIf(dataset)('carries the dataset in a listed chunk', () => {
      const text = chunkText(files);
      expect(
        unescaped(text).includes(NOTE!),
        `the dataset marker was not found in any of: ${files.map((f) => relative(NEXT_SERVER, f)).join(', ')}`,
      ).toBe(true);
    });

    it.runIf(recordings)('carries every committed recording in a listed chunk', () => {
      const text = chunkText(files);
      expect(Object.keys(RECORDINGS).length, 'no recordings are committed').toBeGreaterThan(0);
      for (const rec of Object.values(RECORDINGS)) {
        if (!rec) continue;
        expect(hasRunId(text, rec.meta.run_id), `${rec.meta.run_id} run_id marker`).toBe(true);
        expect(text.includes(rec.meta.dataset_hash), `${rec.meta.run_id} dataset_hash marker`).toBe(true);
      }
    });
  });

  it('a route that does not use the dataset does not need to carry it (the check can tell chunks apart)', () => {
    // The health route imports nothing from the data layer: if the marker were in every chunk
    // (for example in a shared "everything" chunk) the checks above would prove nothing.
    const health = join(NEXT_SERVER, 'app', 'api', 'healthz', 'route.js');
    if (!existsSync(nftOf(health))) return;
    expect(unescaped(chunkText(tracedFiles(health))).includes(NOTE!)).toBe(false);
  });
});

describe('build trace helpers', () => {
  it('reads inlined JSON with escaped quotes', () => {
    expect(hasRunId('x JSON.parse("{\\"meta\\":{\\"run_id\\":\\"R1\\"}}") y', 'R1')).toBe(true);
    expect(hasRunId('{meta:{run_id:"R2"}}', 'R2')).toBe(true);
    expect(hasRunId('{"run_id": "R3"}', 'R3')).toBe(true);
    expect(hasRunId('{"run_id":"R1"}', 'R2')).toBe(false);
    expect(hasRunId('the run_id of R1', 'R1')).toBe(false);
  });
});
