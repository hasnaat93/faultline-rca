import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORBIDDEN_PATTERNS, currentIdentity, findViolations, findViolationsDeep, makePatterns, scrub } from '@/agent/scrub';

// A made-up identity: no real user name appears in this file. The real one is read at run time below.
const FAKE = {
  usernames: ['quokka-tester-99', 'Quokka Tester'],
  homeDirs: ['C:\\Users\\Quokka Tester'],
  tmpDirs: ['C:\\Users\\Quokka Tester\\AppData\\Local\\Temp'],
};
const FAKE_PATTERNS = makePatterns(FAKE);
const names = (text: string, patterns = FAKE_PATTERNS): string[] => findViolations(text, patterns);

/** One sample per pattern, built at run time from the identity. Nothing here is a real person's data. */
function dirtySamples(id: typeof FAKE): Record<string, string> {
  const home = id.homeDirs[0] as string;
  const user = id.usernames[0] as string;
  const uuid = ['0a1b2c3d', '4e5f', '6071', '8293', 'a4b5c6d7e8f9'].join('-');
  return {
    'os-home-dir': `opened ${home}\\notes.txt`,
    'os-temp-dir': `cwd was ${id.tmpDirs[0]}\\abc123\\work`,
    'os-user-name': `owner is ${user} today`,
    'windows-home-path': 'file C:\\Users\\Someone Else\\Desktop\\x.txt',
    'posix-home-path': 'path /home/someone/project/file.ts and /Users/someone/x',
    'appdata-temp-path': 'tmp C:\\Elsewhere\\AppData\\Local\\Temp\\foo',
    'temp-dir-path': ['/var/folders', 'zz', 'T', 'x'].join('/'),
    'claude-config-path': 'see ~/.claude/settings.json',
    'drive-path': 'run D:\\Work\\repo\\scripts\\go.ts',
    'session-id': `{"session_id":"${uuid}"}`,
    'email-address': `mail ${['someone', 'example.org'].join('@')} now`,
    'anthropic-key': `key ${['sk', 'ant', 'api03'].join('-')}-${'A1b2C3d4'.repeat(3)}`,
    'api-key-sk': `key ${'sk-'}${'Zz9Yy8Xx7Ww6Vv5Uu4Tt3'}`,
    'github-token': `token ${['ghp', 'A'.repeat(36)].join('_')}`,
    'aws-key': `id ${'AKIA'}${'B'.repeat(16)}`,
    'jwt': `jwt ${['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3', 'sig_part_abcdef'].join('.')}`,
    'bearer-token': `Authorization: Bearer ${'q'.repeat(30)}`,
    'private-key-block': `${'-----BEGIN '}RSA PRIVATE KEY${'-----'}`,
  };
}

describe('scrub patterns', () => {
  const samples = dirtySamples(FAKE);

  for (const [name, text] of Object.entries(samples)) {
    it(`findViolations catches ${name}`, () => {
      expect(names(text)).toContain(name);
    });
  }

  it('a deliberately dirty text goes through scrub() and then matches no pattern', () => {
    const dirty = Object.values(samples).join('\n');
    expect(names(dirty)).toEqual(expect.arrayContaining(Object.keys(samples)));
    const clean = scrub(dirty, FAKE_PATTERNS);
    expect(names(clean)).toEqual([]);
    // Nothing of the identity survives.
    for (const needle of ['quokka', 'Quokka', 'someone', 'Someone', 'api03', 'AKIA']) expect(clean).not.toContain(needle);
    // Idempotent.
    expect(scrub(clean, FAKE_PATTERNS)).toBe(clean);
  });

  it('catches the JSON-escaped forms a raw recording file has', () => {
    const raw = JSON.stringify({ a: 'C:\\Users\\Quokka Tester\\AppData\\Local\\Temp\\x', b: 'D:\\Work\\repo\\f.ts', c: '/c/Users/someone/x' });
    expect(raw).toContain('\\\\');
    const hits = names(raw);
    expect(hits).toEqual(expect.arrayContaining(['os-home-dir', 'os-temp-dir', 'drive-path']));
    expect(names(scrub(raw, FAKE_PATTERNS))).toEqual([]);
  });

  it('removes the whole home path, leaving no fragment of the user name', () => {
    const out = scrub('C:\\\\Users\\\\Quokka Tester\\\\Documents\\\\a.txt and C:/Users/Quokka Tester/b.txt', FAKE_PATTERNS);
    expect(out.toLowerCase()).not.toContain('quokka');
    expect(out.toLowerCase()).not.toContain('tester');
  });

  it('does not flag ordinary incident text, ids, timestamps or look-alikes', () => {
    const clean = [
      'Customers in Harbour Row (Z3) are seeing "no delivery slots available" for Saturday evening.',
      'The root cause is a config change; the risk-adjusted-score-for-the-picking-queue was unchanged.',
      'LOG-004217 at 2026-03-14T08:20:00Z: task-force-alpha-bravo-charlie-delta started on desk-top-terminal-12345678901.',
      'GET /users/42 returned 200; see https://docs.example.test/home/guide for the runbook.',
      'hash 0e80fd5c3091c5d5704f758e53be5a121223702b2f0153e6cad119e5bafec5de',
      'Slots: 3:00 to 4:00 and a ratio of 12:/34',
      'ask the on-call about the claude-code driver and the .claudeignore-like name',
    ].join('\n');
    expect(names(clean)).toEqual([]);
    expect(scrub(clean, FAKE_PATTERNS)).toBe(clean);
  });

  it('does not treat generic user names (root, runner, admin) as private, so "root cause" stays clean', () => {
    const generic = makePatterns({ usernames: ['root', 'runner', 'runneradmin', 'admin', 'Administrator'], homeDirs: ['/root'], tmpDirs: ['/tmp'] });
    expect(generic.some((p) => p.name === 'os-user-name')).toBe(false);
    const text = 'The root cause: the runner admin restarted the Administrator console.';
    expect(findViolations(text, generic)).toEqual([]);
  });

  it('a short user name (3 letters or fewer) is not turned into a pattern either', () => {
    const short = makePatterns({ usernames: ['bob', 'al'], homeDirs: [], tmpDirs: [] });
    expect(short.some((p) => p.name === 'os-user-name')).toBe(false);
  });

  it('findViolationsDeep reports JSON paths and pattern names, never the matched text', () => {
    const value = { steps: [{ note: samples['email-address'], inputs: { k: 'fine' } }], [samples['os-user-name'] as string]: 1 };
    const hits = findViolationsDeep(value, FAKE_PATTERNS);
    expect(hits.map((h) => h.path)).toEqual(['$.steps[0].note', '$.<key>']);
    expect(JSON.stringify(hits)).not.toContain('someone');
    expect(JSON.stringify(hits)).not.toContain('quokka');
    expect(hits[0]?.patterns).toContain('email-address');
  });

  it('patterns have no global flag, so repeated .test calls are stable', () => {
    for (const p of FORBIDDEN_PATTERNS) expect(p.re.flags).not.toContain('g');
    const t = samples['email-address'] as string;
    expect([names(t), names(t), names(t)].map((a) => a.length)).toEqual([names(t).length, names(t).length, names(t).length]);
  });
});

describe('scrub with the identity of the machine running the test', () => {
  const id = currentIdentity();
  const generic = new Set(['root', 'runner', 'runneradmin', 'admin', 'administrator', 'user', 'ubuntu']);

  it('flags the real home directory and temp directory and scrubs them away', () => {
    const home = homedir();
    const tmp = tmpdir();
    const homeDepth = home.replace(/^[A-Za-z]:/, '').split(/[\\/]+/).filter(Boolean).length;
    const tmpDepth = tmp.replace(/^[A-Za-z]:/, '').split(/[\\/]+/).filter(Boolean).length;
    const lines: string[] = [];
    if (homeDepth >= 2) lines.push(`home ${home}${home.includes('\\') ? '\\' : '/'}notes.txt`, JSON.stringify({ home }));
    if (tmpDepth >= 2) lines.push(`tmp ${join(tmp, 'work')}`, JSON.stringify({ tmp }));
    for (const l of lines) {
      expect(findViolations(l).length, 'a real path must match').toBeGreaterThan(0);
      expect(findViolations(scrub(l))).toEqual([]);
    }
  });

  it('flags the real OS user name unless it is a generic account name', () => {
    const real = id.usernames.filter((n) => n.length >= 4 && !generic.has(n.toLowerCase()));
    if (real.length === 0) {
      expect(FORBIDDEN_PATTERNS.some((p) => p.name === 'os-user-name')).toBe(false);
      return;
    }
    for (const n of real) {
      const text = `the owner is ${n}, again.`;
      expect(findViolations(text)).toContain('os-user-name');
      expect(findViolations(scrub(text))).toEqual([]);
    }
  });
});

describe('the repository data stays clean under the real patterns', () => {
  it('data/incidents.json and the generated dataset match nothing', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    for (const f of ['data/incidents.json', 'src/data/generated/dataset.json']) {
      expect(findViolations(readFileSync(join(root, f), 'utf8')), f).toEqual([]);
    }
  });
});
