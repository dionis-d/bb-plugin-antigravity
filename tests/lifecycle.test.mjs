import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const fixture = name => fileURLToPath(new URL(name, import.meta.url));
const compact = { type: 'text', text: '/compact', mentions: [{ start: 0, end: 8, resource: {
  kind: 'command', trigger: '/', name: 'compact', source: 'command', origin: 'builtin', label: 'compact', argumentHint: null,
} }] };

async function startHost(t, agent = './lifecycle-acp.mjs', env = {}) {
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
  const replies = new Map();
  async function until(predicate) {
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'bridge exited');
      const message = JSON.parse(value);
      if (predicate(message)) return message;
      if (message.id !== undefined && !message.method) replies.set(message.id, message);
    }
  }
  let seq = 0;
  function dispatch(method, params) {
    const id = ++seq;
    send({ id, method, params });
    return id;
  }
  const reply = id => replies.get(id) ?? until(message => message.id === id && !message.method);
  const request = (method, params) => reply(dispatch(method, params));
  const options = { permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask',
    providerOptions: { acpLaunchSpec: { displayName: 'Synthetic ACP', command: process.execPath,
      args: [fixture(agent)], env } } };
  const threadId = 'source';
  const base = { cwd, instructionMode: 'append', options, threadId };
  await request('initialize', { protocolVersion: 1, client: { name: 'test', version: '1' } });
  return { cwd, base, options, threadId, send, until, request, dispatch, reply };
}

async function checkDeferredTool(t, mcpWrapper) {
  const { base, options, request, send, until } = await startHost(t, './deferred-tool-acp.mjs', { FAKE_AGY_MCP_WRAPPER: mcpWrapper });
  const start = await request('thread/start', {
    ...base,
    options: { ...options, instructions: 'Report the synthetic weather.' },
    dynamicTools: [
      { name: 'visible_tool', description: 'Always visible', inputSchema: { type: 'object' }, alwaysListed: true },
      { name: 'weather_probe', description: 'Read synthetic weather', inputSchema: {
        type: 'object', properties: { city: { type: 'string' } },
      } },
    ],
  });
  assert.ok(start.result?.providerThreadId, JSON.stringify(start));
  const deltas = [];
  const collectUntil = predicate => until(message => {
    deltas.push(...(message.params?.deltas ?? []));
    return predicate(message);
  });
  const isBoundary = message => message.params?.deltas?.some(delta => delta.kind === 'turn.boundary');
  const turn = await request('turn/start', {
    threadId: base.threadId, providerThreadId: start.result.providerThreadId, options,
    clientRequestId: 'creq_23456789ab', input: [{ type: 'text', text: 'Check the weather' }],
  });
  assert.ok(turn.result, JSON.stringify(turn));
  const call = await collectUntil(message => message.method === 'item/tool/call' || isBoundary(message));
  assert.equal(call.method, 'item/tool/call', JSON.stringify(deltas));
  assert.equal(call.params.tool, 'weather_probe');
  const expectedArgs = mcpWrapper === 'omitted' ? {} : { city: 'Sample City' };
  const oversized = mcpWrapper === 'generic' || mcpWrapper === 'object';
  if (oversized) {
    expectedArgs.details = ['Preview data:image/png;base64,c3ludGhldGlj', 'x'.repeat(70 * 1024)];
  }
  assert.deepEqual(call.params.arguments, expectedArgs);
  send({ id: call.id, result: { success: true, contentItems: [{ type: 'inputText', text: 'Sunny' }] } });
  await collectUntil(isBoundary);
  const item = deltas.find(delta => delta.kind === 'item.close' && delta.item?.tool === 'weather_probe')?.item;
  assert.equal(item?.server, 'bb', JSON.stringify(deltas));
  if (oversized) {
    for (const { item: displayed } of deltas.filter(delta => delta.item?.tool === 'weather_probe')) {
      assert.equal(displayed.server, 'bb');
      assert.equal(JSON.stringify(displayed.args).includes('data:image/'), false, 'timeline excludes inline image data');
      assert.match(displayed.args.truncated.slice(0, 200), /Sample City.*Preview \[image\]/s);
      const [preview, marker] = displayed.args.truncated.split('\n…[');
      assert.equal(preview.length, 64 * 1024, 'timeline preview fits the SDK display limit');
      assert.match(marker, /^[\d,]+ more characters truncated\]$/);
    }
  } else {
    assert.deepEqual(item.args, expectedArgs);
  }
  assert.equal(deltas.filter(delta => delta.kind === 'item.textDelta' && delta.channel === 'agentMessage')
    .map(delta => delta.text).join(''), 'Sunny');
}

for (const [label, mcpWrapper] of [
  ['generic ACP', 'generic'],
  ['Antigravity MCP', 'object'],
  ['Antigravity MCP with encoded arguments', 'encoded'],
  ['Antigravity MCP without arguments', 'omitted'],
]) {
  test(`Antigravity discovers and displays a deferred BB tool from ${label} updates`, { timeout: 30000 },
    t => checkDeferredTool(t, mcpWrapper));
}

test('fork waits for source turns and only a matching discard releases the session and compact', { timeout: 30000 }, async t => {
  const { cwd, base, options, threadId, send, until, request, dispatch } = await startHost(t);
  const old = (await request('thread/start', base)).result.providerThreadId;
  const replacing = dispatch('thread/start', base);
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

test('Side Chat uses BB live handoff and keeps the source connected', { timeout: 30000 }, async t => {
  const { cwd, base, request } = await startHost(t, './lifecycle-acp.mjs', { TRACE_HANDOFF: '1' });
  const options = id => ({ ...base.options, envVars: { BB_THREAD_ID: id, BB_THREAD_STORAGE: join(cwd, id) } });
  const source = (await request('thread/start', { ...base, options: options('source') })).result.providerThreadId;
  const reply = await request('thread/fork', { ...base, threadId: 'side', options: options('side'), sourceProviderThreadId: source });
  assert.ok(reply.result, JSON.stringify(reply));
  const child = reply.result.providerThreadId;
  assert.notEqual(child, source);
  const trace = (await readFile(join(cwd, 'handoff.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const start = trace.find(entry => entry.method === 'session/new');
  const fork = trace.find(entry => entry.method === 'session/fork');
  assert.equal(fork.pid, start.pid);
  assert.equal(fork.sessionId, source);
  assert.ok(trace.some(entry => entry.method === 'session/close' && entry.sessionId === child && entry.pid === start.pid));
  assert.ok(trace.some(entry => entry.method === 'session/load' && entry.sessionId === child && entry.pid !== start.pid));
  assert.ok(!trace.some(entry => entry.method === 'session/load' && entry.sessionId === source));
});

for (const scenario of ['same settings', 'different settings', 'cancel', 'restore fallback', 'unrestorable']) {
  test(`live fork reserves its source and isolates setup permissions: ${scenario}`, { timeout: 30000 }, async t => {
    const { base, cwd, options, request, dispatch, reply, until, send } = await startHost(t);
    const launch = options.providerOptions.acpLaunchSpec;
    const full = { permissionMode: 'full', permissionScope: 'full', approvalReviewer: null, permissionEscalation: null,
      providerOptions: { acpLaunchSpec: { ...launch, env: { FORK_CONTROL: cwd, NO_RESTORE: String(scenario === 'unrestorable') } } } };
    const same = scenario === 'same settings';
    const sourceOptions = same ? { ...options, providerOptions: full.providerOptions } : full;
    const source = (await request('thread/start', { ...base, options: sourceOptions })).result.providerThreadId;
    const childOptions = same ? sourceOptions : { ...full,
      providerOptions: { ...full.providerOptions, subagentsDisabled: true } };
    const fork = { ...base, threadId: 'child', sourceProviderThreadId: source, options: childOptions };
    const prompt = { threadId: base.threadId, providerThreadId: source, options: sourceOptions,
      clientRequestId: 'creq_23456789ab', input: [{ type: 'text', text: 'Synthetic prompt' }] };
    if (same) {
      const grant = { ...prompt, input: [{ type: 'text', text: 'request grant' }] };
      assert.ok((await request('turn/start', grant)).result);
      const question = await until(message => message.method === 'interaction/request');
      send({ id: question.id, result: { decision: 'allow_for_session', grantedPermissions: null } });
      const boundary = message => message.params?.deltas?.some(delta => delta.kind === 'turn.boundary');
      await until(boundary);
      assert.ok((await request('turn/start', { ...grant, clientRequestId: 'creq_3456789abc' })).result);
      assert.ok(boundary(await until(message => boundary(message) || message.method === 'interaction/request')), 'SDK reused the source grant');
    }
    const pending = dispatch('thread/fork', fork);
    if (scenario === 'unrestorable') {
      assert.match((await reply(pending)).error.message, /cannot be restored/);
    } else {
      assert.match((await request('turn/start', prompt)).error.message, /fork to finish/);
      if (same) {
        const question = await until(message => message.method === 'interaction/request');
        assert.equal(question.params.threadId, 'child');
        send({ id: question.id, result: { decision: 'deny', grantedPermissions: null } });
      }
      const file = join(cwd, 'fork-permission.json');
      let record;
      for (let i = 0; i < 500 && !record; i++) {
        try { record = JSON.parse(await readFile(file, 'utf8')); } catch { await delay(10); }
      }
      // A Full source grants this before BB sees an interaction. A restricted
      // child must receive it on its own ACP connection and deny the native tool.
      assert.deepEqual(record, { decision: 'refuse' });
      assert.match((await request('turn/start', prompt)).error.message, /fork to finish/);
      assert.match((await request('turn/steer', { ...prompt, expectedTurnId: 'active' })).error.message, /fork to finish/);
      assert.match((await request('thread/fork', { ...fork, threadId: 'other' })).error.message, /source thread/);
      assert.match((await request('thread/resume', { ...base, threadId: 'alias', providerThreadId: source })).error.message, /fork to finish/);
      if (scenario === 'restore fallback') await writeFile(join(cwd, 'fail-load'), '');
      if (scenario === 'different settings') await writeFile(join(cwd, 'hold-load'), '');
      if (scenario === 'cancel') {
        assert.ok((await request('thread/stop', { threadId: 'child', providerThreadId: 'pending', intent: 'release', activeTurnId: null })).result.ok);
      }
      await writeFile(join(cwd, 'finish'), '');
      if (scenario === 'different settings') {
        let loading;
        for (let i = 0; i < 500 && !loading; i++) {
          try { loading = await readFile(join(cwd, 'loading'), 'utf8'); } catch { await delay(10); }
        }
        assert.equal(loading, source);
        assert.match((await request('thread/stop', { threadId: base.threadId, providerThreadId: source,
          intent: 'release', activeTurnId: null })).error.message, /fork to finish/);
        await writeFile(join(cwd, 'resume'), '');
      }
      const result = await reply(pending);
      if (scenario === 'restore fallback') {
        assert.match(result.error.message, /original source session could not be restored/);
        assert.match((await request('turn/start', prompt)).error.message, /no active ACP session/i);
        return;
      }
      if (scenario === 'cancel') assert.ok(result.error);
      else assert.ok(result.result.providerThreadId);
    }
    assert.ok((await request('turn/start', prompt)).result);
    const settled = await until(message => message.params?.deltas?.some(delta => delta.kind === 'turn.boundary'));
    assert.equal(settled.params.deltas.find(delta => delta.kind === 'turn.boundary').status, 'completed');
  });
}
