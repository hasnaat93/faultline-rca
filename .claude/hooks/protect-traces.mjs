#!/usr/bin/env node
// PreToolUse hook: blocks Edit, Write, MultiEdit and NotebookEdit calls that touch recorded traces.
//
// Claude Code passes the tool call as JSON on stdin ({ tool_name, tool_input, cwd, ... }). This
// script exits 2 with a message on stderr (which blocks the call and is shown to the model) when the
// target file is inside `recordings/` or `evals/results/` of this repository, and exits 0 otherwise.
//
// Traces are written only by `npm run record`, `npm run eval:model` and `npm run eval:det`, which
// run outside Claude Code and so are not subject to this hook. Not covered: shell commands, 8.3 short names such as `RECORD~1` (the
// matcher in .claude/settings.json is the four file tools), network paths such as `//localhost/d$/...` and symbolic links.
//
// Paths are compared after turning backslashes into slashes, resolving `.` and `..` against the
// payload's cwd, and lower-casing, so `Recordings\x.json`, `d:/repo/recordings/x.json` and
// `evals/../recordings/x.json` are all caught while `recordings-old/x.json` is not.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROTECTED = ['recordings', 'evals/results'];
const PATH_KEYS = ['file_path', 'notebook_path', 'path'];
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** `C:\a\b` -> `c:/a/b`; Git Bash `/c/a/b` -> `c:/a/b`; everything lower-cased with `.` and `..` resolved. */
function normalise(p, cwd) {
  // Windows drops trailing dots and spaces from each name and accepts the `\\?\` prefix, so `recordings./x` is `recordings/x`.
  // `recordings::$INDEX_ALLOCATION/x` names the same folder too: a colon after the drive starts a stream name.
  const dropTrailing = (s) => s.split('/').map((seg) => (seg === '.' || seg === '..' || /^[A-Za-z]:$/.test(seg) ? seg : seg.replace(/:.*$/, '').replace(/[. ]+$/, ''))).join('/');
  const slash = (s) => dropTrailing(s.replace(/\\/g, '/').replace(/^\/\/\?\//, '').replace(/^\/([A-Za-z])(?=\/|$)/, '$1:'));
  let s = slash(p);
  const absolute = /^[A-Za-z]:\//.test(s) || s.startsWith('/');
  if (!absolute) s = `${slash(cwd)}/${s}`;
  const drive = /^([A-Za-z]:)(\/.*)?$/.exec(s);
  const out = drive ? `${drive[1]}${posix.normalize(drive[2] ?? '/')}` : posix.normalize(s);
  return out.toLowerCase().replace(/\/+$/, '');
}

/** The protected folder a path is inside, or null. `root` is the repository root. */
function protectedFolder(target, root) {
  const prefix = `${root}/`;
  if (!target.startsWith(prefix)) return null;
  const rel = target.slice(prefix.length);
  for (const dir of PROTECTED) {
    if (rel === dir || rel.startsWith(`${dir}/`)) return dir;
  }
  return null;
}

function main() {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    // Exit code 2 blocks the call: a call that cannot be read cannot be checked.
    process.stderr.write('protect-traces: could not read the tool call from stdin, so the call is blocked\n');
    process.exit(2);
  }
  // Reads are fine. A payload that names no tool is checked anyway, to fail on the safe side.
  if (payload && typeof payload.tool_name === 'string' && !WRITE_TOOLS.has(payload.tool_name)) process.exit(0);
  const input = payload && typeof payload === 'object' ? payload.tool_input : undefined;
  if (!input || typeof input !== 'object') process.exit(0);

  const here = fileURLToPath(import.meta.url);
  const root = normalise(posix.dirname(posix.dirname(posix.dirname(here.replace(/\\/g, '/')))), '/');
  const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();

  for (const key of PATH_KEYS) {
    const value = input[key];
    if (typeof value !== 'string' || value === '') continue;
    const dir = protectedFolder(normalise(value, cwd), root);
    if (dir) {
      process.stderr.write(
        `Blocked: ${dir}/ holds recorded traces and results, and they are never edited by hand. ` +
          'Record again with `npm run record` (or `npm run eval:model`) and say how many runs were made.\n',
      );
      process.exit(2);
    }
  }
  process.exit(0);
}

main();
