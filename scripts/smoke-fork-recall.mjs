// Run explicitly with node --experimental-strip-types scripts/smoke-fork-recall.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveAntigravityCommand } from '../cli.ts';

const bridgeEntry = fileURLToPath(new URL('./smoke-bridge.mjs', import.meta.url));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function launchBridge(cwd, state) {
  const child = spawn(process.execPath, ['--experimental-strip-types', bridgeEntry], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, BB_ANTIGRAVITY_TASK_STATE_DIR: state },
  });
  let stopped = false;
  const closed = new Promise(resolve => child.once('close', () => { stopped = true; resolve(); }));
  child.on('error', () => { stopped = true; });
  child.stdin.on('error', () => { stopped = true; });
  let seq = 0;
  let inbox = [];
  const send = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method && msg.id !== undefined) {
      if (msg.method === 'interaction/request') send({ id: msg.id, result: { decision: 'deny', grantedPermissions: null } });
      else send({ id: msg.id, error: { code: -32601, message: 'Unsupported request' } });
    } else inbox.push(msg);
  });
  return {
    async request(method, params) {
      inbox = [];
      const id = ++seq;
      send({ method, params, id });
      const end = Date.now() + 60000;
      let response;
      const deltas = [];
      while (Date.now() < end && !stopped) {
        for (const msg of inbox.splice(0)) {
          if (msg.id === id) response = msg;
          if (msg.method === 'thread/delta' && msg.params.threadId === params.threadId) deltas.push(...msg.params.deltas);
        }
        if (response?.error) {
          const message = String(response.error.message);
          const reason = /auth|login|sign.in/i.test(message) ? 'authentication' :
            /does not advertise.*fork/i.test(message) ? 'fork unsupported' : 'RPC error';
          throw new Error(`${method} failed (${reason}, code ${Number(response.error.code)})`);
        }
        if (response && method !== 'turn/start') return response.result;
        const boundary = deltas.find(d => d.kind === 'turn.boundary');
        if (response && boundary) {
          const category = deltas.find(d => d.kind === 'provider.error')?.errorInfo?.category;
          assert.equal(boundary.status, 'completed', `Turn did not complete (${category ?? boundary.status})`);
          return deltas.filter(d => d.channel === 'agentMessage' && d.kind === 'item.textDelta').map(d => d.text).join('').trim();
        }
        await delay(20);
      }
      throw new Error(`${method}: ${stopped ? 'bridge exited' : '60s timeout'}`);
    },
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 3000);
      try { await closed; } finally { clearTimeout(timer); }
    },
  };
}

export async function checkRecall({ launchSpec, clean, log = console.log }) {
  const root = await mkdtemp(join(tmpdir(), 'bb-fork-recall-'));
  const cwd = join(root, 'workspace');
  const sessions = new Map();
  const options = {
    permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
    providerOptions: { autoApprove: false, subagentsDisabled: true, acpLaunchSpec: launchSpec(root) },
  };
  const base = { cwd, options, instructionMode: 'append' };
  let bridge;
  let turn = 0;
  async function start() {
    bridge = launchBridge(cwd, join(root, 'state'));
    await bridge.request('initialize', { protocolVersion: 1, client: { name: 'fork-recall', version: '1' } });
  }
  function created(thread, id) {
    assert.ok(uuid.test(id), 'Expected a new CLI session UUID');
    sessions.set(thread, id);
    log(`Created ${thread} ${id}`);
  }
  async function prompt(thread, text) {
    const clientRequestId = 'creq_' + String.fromCharCode(97 + turn++).repeat(10);
    return bridge.request('turn/start', { threadId: thread, providerThreadId: sessions.get(thread), options,
      clientRequestId, input: [{ type: 'text', text: 'Use only this conversation. Do not use tools. ' + text }] });
  }
  const marker = () => randomBytes(12).toString('hex');
  const shared = marker(), source = marker(), fork = marker();
  const remember = (thread, key, value) => prompt(thread, `Remember that the ${key} code is ${value}. Reply OK.`);
  try {
    await mkdir(cwd);
    await start();
    created('source', (await bridge.request('thread/start', { ...base, threadId: 'source' })).providerThreadId);
    await remember('source', 'shared', shared);
    created('fork', (await bridge.request('thread/fork', { ...base, threadId: 'fork', sourceProviderThreadId: sessions.get('source') })).providerThreadId);
    assert.notEqual(sessions.get('fork'), sessions.get('source'));
    await bridge.close();
    await start();
    for (const [threadId, providerThreadId] of sessions) {
      const resumed = await bridge.request('thread/resume', { ...base, threadId, providerThreadId });
      assert.equal(resumed.providerThreadId, providerThreadId);
      log(`Restored ${threadId} ${providerThreadId}`);
    }
    const failures = [];
    const inherited = await prompt('fork', 'What is the shared code? Reply with the code alone.');
    if (inherited !== shared) failures.push('Fork did not recall inherited code');
    await remember('source', 'amber', source);
    await remember('fork', 'blue', fork);
    for (const [thread, expected] of [['source', [shared, source, 'UNKNOWN']], ['fork', [shared, 'UNKNOWN', fork]]]) {
      const answer = await prompt(thread, 'What are the shared, amber, and blue codes in that order? Use UNKNOWN for each missing code. Reply with only the three values separated by spaces.');
      if (answer.split(/\s+/).join(' ') !== expected.join(' ')) failures.push(`${thread} failed branch recall`);
    }
    assert.ok(!failures.length, failures.join('. '));
    log('Inherited history and bidirectional private recall passed (6 prompts).');
  } finally {
    await bridge?.close();
    const failed = [];
    try {
      for (const id of new Set(sessions.values())) {
        try { await clean(id, cwd); log(`Cleaned session ${id}`); }
        catch { failed.push(id); }
      }
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      log('Removed scratch directory.');
    }
    if (failed.length) throw new Error('Could not clean sessions ' + failed.join(', '));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = resolveAntigravityCommand('agy');
  assert.ok(command, 'Install and sign in to agy before running this live check.');
  await checkRecall({
    launchSpec: root => ({ displayName: 'Antigravity CLI', command, env: {},
      args: ['acp', '--disable-telemetry', '--sandbox', '--include-default-customizations=false', '--log-file', join(root, 'acp.log')] }),
    clean: (id, cwd) => execFileSync(command, ['conversations', 'clean', '--yes', id], { cwd, stdio: 'ignore', windowsHide: true, timeout: 15000 }),
  });
}
