// Stands in for the `claude` executable in driver tests.
//
// Launch: node tests/fake-claude.mjs <record-file> <script-file> <real claude flags...>
// The driver puts its own flags after the two leading arguments, exactly as it would for `claude`.
//
// - Appends one JSON line per call to <record-file>: the flags, the working directory and its
//   listing at start, whether CLAUDECODE was set, the stdin text, the system prompt file's content
//   (read while the file still exists), the pid and the command-line length.
// - Answers from <script-file>, a JSON array of replies used in call order (the last one repeats):
//     { kind: 'result', structured_output, usage?, total_cost_usd?, ...overrides }
//         a CLI result object. It also carries session_id and cwd, like the real CLI, so tests can
//         check that the driver does not keep them.
//     { kind: 'raw', stdout, stderr?, code? }   print this text as is
//     { kind: 'hang' }                          never answer (timeout test)
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const [recordFile, scriptFile, ...flags] = process.argv.slice(2);

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const stdin = Buffer.concat(chunks).toString('utf8');
  const callIndex = existsSync(recordFile) ? readFileSync(recordFile, 'utf8').split('\n').filter(Boolean).length : 0;

  const at = (name) => {
    const i = flags.indexOf(name);
    return i >= 0 ? flags[i + 1] : undefined;
  };
  const sysFile = at('--system-prompt-file');
  const record = {
    callIndex,
    pid: process.pid,
    flags,
    commandLineLength: flags.reduce((n, a) => n + a.length + 1, 0),
    cwd: process.cwd(),
    cwdEntries: readdirSync(process.cwd()),
    claudecodeSet: 'CLAUDECODE' in process.env,
    stdin,
    stdinSha256: createHash('sha256').update(stdin).digest('hex'),
    systemPromptFile: sysFile,
    systemPromptFileContent: sysFile && existsSync(sysFile) ? readFileSync(sysFile, 'utf8') : undefined,
    systemPromptArg: at('--system-prompt'),
  };
  appendFileSync(recordFile, JSON.stringify(record) + '\n');

  const script = JSON.parse(readFileSync(scriptFile, 'utf8'));
  const reply = script[Math.min(callIndex, script.length - 1)];

  if (reply.kind === 'hang') {
    setInterval(() => {}, 1000);
    return;
  }
  if (reply.kind === 'raw') {
    if (reply.stderr) process.stderr.write(reply.stderr);
    process.stdout.write(reply.stdout ?? '', () => process.exit(reply.code ?? 0));
    return;
  }
  const { kind, structured_output, usage, total_cost_usd, ...overrides } = reply;
  const out = {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 2100,
    num_turns: 1,
    session_id: '11111111-2222-3333-4444-555555555555',
    cwd: process.cwd(),
    result: JSON.stringify(structured_output ?? null),
    structured_output,
    total_cost_usd: total_cost_usd ?? 0.0123,
    usage: usage ?? { input_tokens: 2, cache_creation_input_tokens: 1500, cache_read_input_tokens: 0, output_tokens: 90, service_tier: 'standard' },
    ...overrides,
  };
  process.stdout.write(JSON.stringify(out), () => process.exit(0));
});
