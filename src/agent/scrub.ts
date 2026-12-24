import { homedir, tmpdir, userInfo } from 'node:os';

/**
 * Removes or detects anything that must never be committed: home-directory paths, temp-dir paths,
 * session ids, emails, key prefixes such as `sk-ant-`, `.claude` paths and the owner's OS user
 * name. The recorder (`scripts/record.ts`), `scripts/scrub-check.ts` and the tests all use these
 * patterns.
 *
 * Nothing here contains a literal user name. The user name, home directory and temp directory are
 * read from the running process (`os`, `process.env`) when this module loads. `makePatterns` takes
 * them as an argument so tests can inject a made-up identity.
 *
 * A pattern has to match the RAW JSON text of a recording as well, where a backslash is written
 * `\\`, so every path separator is matched as `[\\/]+` (one or more of backslash or slash).
 *
 * Model-authored text is never rewritten by the recorder: `scrub` is for text the harness wrote
 * (log lines, error details). A model-authored string that matches makes the recorder discard the
 * run instead (see `scripts/record.ts`).
 */
export interface Identity {
  /** OS user names (the 8.3 short form is derived from them where it applies). */
  usernames: string[];
  homeDirs: string[];
  tmpDirs: string[];
}

export interface ForbiddenPattern {
  name: string;
  /** No `g` flag: safe to call `.test` on repeatedly. `scrub` builds a global copy. */
  re: RegExp;
  /** Replacement text used by `scrub`. */
  replacement: string;
}

/** User names that are not private and would match ordinary words or CI accounts. */
const GENERIC_USERNAMES = new Set([
  'root', 'admin', 'administrator', 'user', 'users', 'runner', 'runneradmin', 'ubuntu', 'vsts', 'builder',
  'node', 'docker', 'vercel', 'guest', 'default', 'public', 'system', 'test', 'tester', 'ci', 'build', 'github',
  'azureuser', 'ec2-user', 'jenkins', 'buildkite', 'circleci', 'nobody', 'daemon', 'www-data',
]);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
const SEP = '[\\\\/]+';

/** `C:\Users\x y` and `/home/x` become a regex that accepts either slash, doubled slashes and any drive letter. */
function dirRegexSource(dir: string): string {
  const segs = dir.replace(/^[A-Za-z]:/, '').split(/[\\/]+/).filter(Boolean);
  return `(?:[A-Za-z]:)?${SEP}${segs.map(escapeRe).join(SEP)}`;
}

/** Number of path segments below the drive or root. */
const depth = (dir: string): number => dir.replace(/^[A-Za-z]:/, '').split(/[\\/]+/).filter(Boolean).length;

function safe(f: () => string): string {
  try {
    return f();
  } catch {
    return '';
  }
}

/** The identity of the process that is running now. */
export function currentIdentity(): Identity {
  const names = new Set<string>();
  const add = (n: string | undefined): void => {
    if (typeof n === 'string' && n.trim() !== '') names.add(n.trim());
  };
  add(safe(() => userInfo().username));
  add(process.env.USERNAME);
  add(process.env.USER);
  add(process.env.LOGNAME);
  const home = safe(homedir);
  // The last folder of the home directory is the profile name, which can differ from the login name.
  add(home.split(/[\\/]+/).filter(Boolean).pop());
  return { usernames: [...names], homeDirs: home ? [home] : [], tmpDirs: [safe(tmpdir)].filter(Boolean) };
}

/** Builds the pattern list in scrub order: exact runtime values first, generic shapes after. */
export function makePatterns(identity: Identity): ForbiddenPattern[] {
  const out: ForbiddenPattern[] = [];
  const p = (name: string, source: string, flags: string, replacement: string): void => {
    out.push({ name, re: new RegExp(source, flags), replacement });
  };

  // 1. Exact runtime values. Order matters: the temp dir and home dir go before the bare user name,
  //    or a fragment of the name would survive inside a longer path.
  for (const dir of identity.tmpDirs) {
    // A one-folder temp dir such as /tmp is too common a string to forbid.
    if (depth(dir) >= 2) p('os-temp-dir', `${dirRegexSource(dir)}(?:${SEP}[^\\s"'<>|]*)?`, 'i', '[redacted-temp-path]');
  }
  for (const dir of identity.homeDirs) {
    if (depth(dir) >= 2) p('os-home-dir', dirRegexSource(dir), 'i', '[redacted-home-path]');
  }
  const bodies = new Set<string>();
  for (const n of identity.usernames) {
    if (n.length < 4 || GENERIC_USERNAMES.has(n.toLowerCase())) continue;
    bodies.add(escapeRe(n));
    // Windows 8.3 short form of a long profile folder, for example ABCDEF~1.
    const short = n.replace(/[^A-Za-z0-9]/g, '').slice(0, 6);
    if (n.length > 8 && short.length >= 4) bodies.add(`${escapeRe(short)}~\\d`);
  }
  for (const body of bodies) p('os-user-name', `(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, 'i', '[redacted-user]');

  // 2. Generic shapes.
  p('windows-home-path', `(?<![A-Za-z0-9\\\\])[A-Za-z]:${SEP}(?:Users|Documents and Settings)${SEP}[^\\\\/"'<>|:*?\\r\\n]+`, 'i', '[redacted-home-path]');
  p('posix-home-path', `(?<![A-Za-z0-9_.:-])(?:/[a-z])?/(?:Users|home)/[^\\s/"'<>|\\\\]+`, '', '[redacted-home-path]');
  p('appdata-temp-path', `AppData${SEP}Local${SEP}Temp(?:${SEP}[^\\s"'<>|]*)?`, 'i', '[redacted-temp-path]');
  p('temp-dir-path', `(?:/var/folders/[^\\s"'<>|]*|${SEP}Temp${SEP}claude[^\\s"'<>|]*|faultline-cc-(?:cwd|sys)-[A-Za-z0-9]+)`, 'i', '[redacted-temp-path]');
  p('claude-config-path', `(?<![A-Za-z0-9_])\\.claude(?![A-Za-z0-9_])`, 'i', '[redacted-claude-path]');
  p('drive-path', `(?<![A-Za-z0-9\\\\])[A-Za-z]:${SEP}[A-Za-z0-9_$.][^\\s"'<>|:*?]*`, '', '[redacted-path]');
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  p('session-id', `(?:session.{0,24}?${uuid}|${uuid}.{0,24}?session)`, 'i', '[redacted-session]');
  p('email-address', `[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}`, '', '[redacted-email]');
  p('anthropic-key', `\\bsk-ant-[A-Za-z0-9_-]{6,}`, '', '[redacted-key]');
  p('api-key-sk', `\\bsk-[A-Za-z0-9_-]{20,}`, '', '[redacted-key]');
  p('github-token', `\\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})`, '', '[redacted-key]');
  p('aws-key', `\\bAKIA[0-9A-Z]{16}\\b`, '', '[redacted-key]');
  p('slack-token', `\\bxox[abprs]-[A-Za-z0-9-]{10,}`, '', '[redacted-key]');
  p('google-key', `\\bAIza[0-9A-Za-z_-]{30,}`, '', '[redacted-key]');
  p('jwt', `\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}`, '', '[redacted-key]');
  p('bearer-token', `\\bBearer\\s+[A-Za-z0-9._~+/=-]{20,}`, 'i', 'Bearer [redacted-key]');
  p('private-key-block', `-----BEGIN [A-Z ]*PRIVATE KEY-----`, '', '[redacted-key]');
  return out;
}

export const FORBIDDEN_PATTERNS: ForbiddenPattern[] = makePatterns(currentIdentity());

/** Replaces every match with a fixed marker. Idempotent. Use only on text the harness wrote. */
export function scrub(text: string, patterns: ForbiddenPattern[] = FORBIDDEN_PATTERNS): string {
  let out = text;
  for (const { re, replacement } of patterns) {
    out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), replacement);
  }
  return out;
}

/** Names of the patterns that match, empty if the text is clean. Never returns the matched text. */
export function findViolations(text: string, patterns: ForbiddenPattern[] = FORBIDDEN_PATTERNS): string[] {
  const hits: string[] = [];
  for (const { name, re } of patterns) {
    if (re.test(text) && !hits.includes(name)) hits.push(name);
  }
  return hits;
}

export interface DeepViolation {
  path: string;
  patterns: string[];
}

/** Violations in every string of a JSON-like value (object keys included), as JSON paths and pattern names. The matched text is never returned. */
export function findViolationsDeep(value: unknown, patterns: ForbiddenPattern[] = FORBIDDEN_PATTERNS): DeepViolation[] {
  const found: DeepViolation[] = [];
  const visit = (v: unknown, path: string): void => {
    if (typeof v === 'string') {
      const hits = findViolations(v, patterns);
      if (hits.length > 0) found.push({ path, patterns: hits });
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => visit(x, `${path}[${i}]`));
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        const hits = findViolations(k, patterns);
        if (hits.length > 0) found.push({ path: `${path}.<key>`, patterns: hits });
        visit(x, `${path}.${k}`);
      }
    }
  };
  visit(value, '$');
  return found;
}
