import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildTraceId } from '../src/trace';

// End-to-end over the REAL compiled Stop entrypoint. Stop is advisory: it
// reports the finished turn to Reva and must never block, print a hook
// response or fail the turn, so the contract here is "always exit 0 with empty
// stdout", plus exactly what lands on the wire.

interface Captured {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

interface StopRun {
  code: number | null;
  stdout: string;
  stderr: string;
  requests: Captured[];
}

const STOP_INPUT = {
  session_id: 'sess-1',
  turn_id: 'turn-1',
  cwd: '.',
  hook_event_name: 'Stop',
  model: 'gpt-5.6-terra',
  permission_mode: 'default',
  stop_hook_active: false,
  last_assistant_message: 'I added the login form.',
  transcript_path: null,
};

async function runStop(
  input: unknown,
  options: { status?: number; env?: Record<string, string>; host?: string } = {},
): Promise<StopRun> {
  const requests: Captured[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body: any;
      try {
        body = JSON.parse(raw);
      } catch {
        body = undefined;
      }
      requests.push({ url: req.url || '', headers: req.headers, body });
      res.writeHead(options.status ?? 202, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reva-stop-'));
  try {
    const child = spawn(process.execPath, [path.resolve(__dirname, '../src/stop.js')], {
      env: {
        ...process.env,
        REVA_POLICY_STORE_ID: '',
        REVA_DEBUG: '',
        REVA_HOST: options.host ?? `127.0.0.1:${address.port}`,
        REVA_AUTH_TOKEN: 'test-token',
        REVA_AGENT_ID: 'test-agent',
        PLUGIN_DATA: dataDir,
        REVA_CODEX_AUTH_PATH: path.join(dataDir, 'no-auth.json'),
        CODEX_HOME: dataDir,
        ...options.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c) => (stderr += c));
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    return { code, stdout, stderr, requests };
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

test('Stop summarizes the turn: the turn trace id, the thread id and the final reply', async () => {
  const run = await runStop(STOP_INPUT);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout, '');
  assert.equal(run.requests.length, 1);
  const [req] = run.requests;
  assert.equal(req.url, '/pdp/ai/access/ai/trace/summarize');
  assert.deepEqual(req.body, {
    // The same id UserPromptSubmit / PreToolUse / PostToolUse derive from turn_id.
    trace_id: buildTraceId('turn-1'),
    thread_id: 'sess-1',
    output: 'I added the login form.',
  });
  assert.equal(req.headers['x-api-token'], 'test-token');
  assert.equal(req.headers['x-api-origin-app'], 'CODEX');
  assert.equal(req.headers['x-reva-thread-id'], 'sess-1');
  assert.equal(req.headers['x-reva-verification-codes'], undefined);
});

test('Stop sends no output when the turn ended without assistant text', async () => {
  for (const last_assistant_message of [null, '', '   ']) {
    const run = await runStop({ ...STOP_INPUT, last_assistant_message });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.requests.length, 1);
    assert.equal('output' in run.requests[0].body, false);
    assert.equal(run.requests[0].body.trace_id, buildTraceId('turn-1'));
  }
});

test('Stop truncates a long reply to 16 KiB', async () => {
  const run = await runStop({ ...STOP_INPUT, last_assistant_message: 'x'.repeat(40_000) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(Buffer.byteLength(run.requests[0].body.output, 'utf8'), 16 * 1024);
});

test('Stop never fails the turn: a rejected summarize still exits 0 with empty stdout', async () => {
  const run = await runStop(STOP_INPUT, { status: 500 });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout, '');
});

test('Stop never fails the turn: an unreachable Reva still exits 0 with empty stdout', async () => {
  // Port 1 refuses connections immediately.
  const run = await runStop(STOP_INPUT, { host: '127.0.0.1:1' });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout, '');
});

test('Stop never fails the turn: a missing token still exits 0 and calls nothing', async () => {
  const run = await runStop(STOP_INPUT, { env: { REVA_AUTH_TOKEN: '' } });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout, '');
  assert.equal(run.requests.length, 0);
});

test('Stop skips summarize when the payload has no turn_id', async () => {
  const { turn_id: _drop, ...noTurn } = STOP_INPUT;
  const run = await runStop(noTurn);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.requests.length, 0);
});
