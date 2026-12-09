import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const fixture = name => fileURLToPath(new URL(name, import.meta.url));
const compact = { type: 'text', text: '/compact', mentions: [{ start: 0, end: 8, resource: {
  kind: 'command', trigger: '/', name: 'compact', source: 'command', origin: 'builtin', label: 'compact', argumentHint: null,
} }] };

test('fork waits for source turns and only a matching discard releases the session and compact', { timeout: 30000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'bb-lifecycle-'));
  const host = spawn(process.execPath, ['--experimental-strip-types', fixture('./health-bridge-fixture.mjs'), '--interactive'], {
    env: { ...process.env, USERPROFILE: cwd, HOME: cwd }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const closed = new Promise(resolve => host.once('close', resolve));
  t.after(async () => {
    host.stdin.end();
    await closed;
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const send = message => host.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function until(predicate) {
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'bridge exited');
      const message = JSON.parse(value);
      if (predicate(message)) return message;
    }
  }
  let seq = 0;
  function request(method, params) {
    const id = ++seq;
    send({ id, method, params });
    return until(message => message.id === id && !message.method);
  }
  const options = { permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
    providerOptions: { acpLaunchSpec: { displayName: 'Synthetic ACP', command: process.execPath,
      args: [fixture('./lifecycle-acp.mjs')], env: {} } } };
  const threadId = 'source';
  const base = { cwd, instructionMode: 'append', options, threadId };
  await request('initialize', { protocolVersion: 1, client: { name: 'test', version: '1' } });
  const old = (await request('thread/start', base)).result.providerThreadId;
  const replacing = ++seq;
  send({ id: replacing, method: 'thread/start', params: base });
  const duringSetup = await request('thread/discard', { threadId, providerThreadId: old });
  assert.match(duringSetup.error.message, /setup or shutdown/);
  const providerThreadId = (await until(message => message.id === replacing)).result.providerThreadId;
  assert.notEqual(old, providerThreadId);
  const discard = session => request('thread/discard', { threadId, providerThreadId: session });
  const fork = () => request('thread/fork', { ...base, threadId: 'child', sourceProviderThreadId: providerThreadId });
  let turnNumber = 0;
  const turn = input => request('turn/start', { threadId, providerThreadId,
    clientRequestId: 'creq_' + String.fromCharCode(97 + turnNumber++).repeat(10), options, input: [input] });
  const delta = kind => until(message => message.params?.threadId === threadId && message.params.deltas?.some(d => d.kind === kind));

  assert.ok((await discard(old)).result.ok);
  assert.ok((await turn({ type: 'text', text: 'wait for permission' })).result);
  const interaction = await until(message => message.method === 'interaction/request');
  assert.match((await fork()).error.message, /source thread/);
  send({ id: interaction.id, result: { decision: 'deny', grantedPermissions: null } });
  await delta('turn.boundary');
  await delta('turn.open'); // The SDK opened this turn for an unsolicited ACP update.
  assert.match((await fork()).error.message, /source thread/);
  await delta('turn.boundary');
  assert.ok((await fork()).result.providerThreadId);

  const logs = join(cwd, '.gemini', 'antigravity-cli', 'brain', providerThreadId, '.system_generated', 'logs');
  await mkdir(logs, { recursive: true });
  await writeFile(join(logs, 'transcript.jsonl'), '{}\n');
  assert.ok((await turn(compact)).result);
  assert.ok((await discard(old)).result.ok);
  assert.match((await turn(compact)).error.message, /compaction is already in progress/);
  assert.ok((await discard(providerThreadId)).result.ok);
  assert.match((await turn({ type: 'text', text: 'after release' })).error.message, /no active ACP session/i);
  assert.equal((await request('thread/resume', { ...base, providerThreadId })).result.providerThreadId, providerThreadId);
  assert.ok((await turn(compact)).result);
  assert.ok((await discard(providerThreadId)).result.ok);
});
