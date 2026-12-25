import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const HOOK = join(ROOT, '.claude', 'hooks', 'protect-traces.mjs');

function runHook(stdin: string): { code: number | null; stderr: string; stdout: string } {
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', shell: false, timeout: 15_000, windowsHide: true });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

function call(tool: string, input: Record<string, unknown>, cwd: string = ROOT): ReturnType<typeof runHook> {
  return runHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, cwd, tool_input: input }));
}

const win = process.platform === 'win32';

describe('protect-traces hook: blocked', () => {
  const blocked: Array<[string, string, Record<string, unknown>, string?]> = [
    ['Write into recordings (relative)', 'Write', { file_path: 'recordings/run-r1.json', content: '{}' }],
    ['Edit into recordings (absolute)', 'Edit', { file_path: join(ROOT, 'recordings', 'run-r3.json'), old_string: 'a', new_string: 'b' }],
    ['Write into evals/results (relative)', 'Write', { file_path: 'evals/results/spend.json', content: '{}' }],
    ['MultiEdit into evals/results (absolute)', 'MultiEdit', { file_path: join(ROOT, 'evals', 'results', 'x.json'), edits: [] }],
    ['NotebookEdit through notebook_path', 'NotebookEdit', { notebook_path: 'recordings/analysis.ipynb', new_source: 'x' }],
    ['backslashes', 'Write', { file_path: 'recordings\\run-r2.json', content: '{}' }],
    ['absolute path with forward slashes', 'Write', { file_path: join(ROOT, 'recordings', 'LOG.md').replace(/\\/g, '/'), content: '' }],
    ['dot-dot traversal', 'Write', { file_path: 'src/../recordings/run-r1.json', content: '{}' }],
    ['traversal out of evals/drafts into results', 'Edit', { file_path: 'evals/drafts/../results/spend.json', old_string: 'a', new_string: 'b' }],
    ['upper-case folder name', 'Write', { file_path: 'Recordings/Run-R1.json', content: '{}' }],
    ['the index file', 'Edit', { file_path: 'recordings/index.ts', old_string: 'a', new_string: 'b' }],
    ['the folder itself', 'Write', { file_path: 'evals/results', content: '' }],
    ['a trailing dot, which Windows drops', 'Write', { file_path: 'recordings./x.json', content: '{}' }],
    ['a trailing space in the folder name', 'Write', { file_path: 'evals/results /x.json', content: '{}' }],
    ['the extended-length prefix', 'Write', { file_path: `\\\\?\\${join(ROOT, 'recordings', 'x.json')}`, content: '{}' }],
    ['a nested new folder', 'Write', { file_path: 'evals/results/old/2026/x.json', content: '' }],
  ];
  for (const [name, tool, input] of blocked) {
    it(`blocks: ${name}`, () => {
      const r = call(tool, input);
      expect(r.code, r.stderr).toBe(2);
      expect(r.stderr).toMatch(/never edited by hand/);
      expect(r.stderr).toMatch(/recordings|evals\/results/);
    });
  }

  it('blocks a relative path resolved against the payload cwd (a subfolder)', () => {
    const r = call('Write', { file_path: '../recordings/run-r1.json', content: '{}' }, join(ROOT, 'scripts'));
    expect(r.code, r.stderr).toBe(2);
  });

  it('blocks a path written as `./recordings/x`', () => {
    expect(call('Write', { file_path: './recordings/run-r1.json', content: '' }).code).toBe(2);
  });

  it.skipIf(!win)('blocks a Windows path whatever the case of the drive letter', () => {
    const p = join(ROOT, 'recordings', 'run-r1.json');
    const flipped = `${p[0]?.toLowerCase() === p[0] ? p[0]?.toUpperCase() : p[0]?.toLowerCase()}${p.slice(1)}`;
    expect(call('Write', { file_path: flipped, content: '' }).code).toBe(2);
    expect(call('Write', { file_path: p, content: '' }).code).toBe(2);
  });

  it('blocks a stream name for a protected folder or file', () => {
    expect(call('Write', { file_path: 'recordings::$INDEX_ALLOCATION/run-r1.json', content: '' }).code).toBe(2);
    expect(call('Write', { file_path: 'recordings/run-r1.json::$DATA', content: '' }).code).toBe(2);
  });

  it.skipIf(!win)('blocks a Git Bash style path (/d/...)', () => {
    const p = join(ROOT, 'recordings', 'run-r1.json');
    const m = /^([A-Za-z]):\\(.*)$/.exec(p);
    if (!m) throw new Error('expected a drive path');
    const gitBash = `/${(m[1] as string).toLowerCase()}/${(m[2] as string).replace(/\\/g, '/')}`;
    expect(call('Write', { file_path: gitBash, content: '' }).code).toBe(2);
  });
});

describe('protect-traces hook: allowed', () => {
  const allowed: Array<[string, string, Record<string, unknown>]> = [
    ['a look-alike folder recordings-old', 'Write', { file_path: 'recordings-old/x.json', content: '' }],
    ['a look-alike folder results-old', 'Write', { file_path: 'evals/results-old/x.json', content: '' }],
    ['a folder named recordings deeper in the tree', 'Write', { file_path: 'docs/recordings/notes.md', content: '' }],
    ['source code', 'Edit', { file_path: 'src/agent/scrub.ts', old_string: 'a', new_string: 'b' }],
    ['the fixture drafts', 'Edit', { file_path: 'evals/drafts/F1.json', old_string: 'a', new_string: 'b' }],
    ['the eval scripts', 'Write', { file_path: 'evals/run-model.ts', content: '' }],
    ['a file named like the folder', 'Write', { file_path: 'recordings.md', content: '' }],
    ['traversal that ends outside', 'Write', { file_path: 'recordings/../src/x.ts', content: '' }],
    ['another project with the same folder name', 'Write', { file_path: join(tmpdir(), 'other-project', 'recordings', 'x.json'), content: '' }],
  ];
  for (const [name, tool, input] of allowed) {
    it(`allows: ${name}`, () => {
      const r = call(tool, input);
      expect(r.code, r.stderr).toBe(0);
      expect(r.stderr).toBe('');
    });
  }

  it('allows other tools and calls without a path', () => {
    expect(call('Bash', { command: 'ls recordings' }).code).toBe(0);
    expect(call('Read', { file_path: 'recordings/run-r1.json' }).code).toBe(0);
    expect(call('Write', {}).code).toBe(0);
    expect(runHook(JSON.stringify({ tool_name: 'Write' })).code).toBe(0);
  });

  it('unreadable input blocks the call with a message (exit 2)', () => {
    const r = runHook('not json');
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/could not read the tool call/);
  });
});

describe('.claude/settings.json', () => {
  const settings = JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json'), 'utf8')) as {
    permissions?: { deny?: string[] };
    hooks?: { PreToolUse?: Array<{ matcher?: string; hooks?: Array<{ type?: string; command?: string }> }> };
  };

  it('keeps the permission denies for both folders', () => {
    const deny = settings.permissions?.deny ?? [];
    for (const rule of ['Edit(recordings/**)', 'Write(recordings/**)', 'Edit(evals/results/**)', 'Write(evals/results/**)']) expect(deny).toContain(rule);
  });

  it('runs the hook before the four file-writing tools', () => {
    const entry = settings.hooks?.PreToolUse?.find((e) => (e.hooks ?? []).some((h) => (h.command ?? '').includes('protect-traces.mjs')));
    expect(entry, 'a PreToolUse entry that runs protect-traces.mjs').toBeDefined();
    const matcher = (entry?.matcher ?? '').split('|');
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) expect(matcher).toContain(tool);
    expect(entry?.hooks?.[0]?.type).toBe('command');
  });
});
