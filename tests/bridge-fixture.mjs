import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isSubagentsDisabled } from '../subagents.ts';
import { fileURLToPath } from 'node:url';
import { experimental_providerBridge as bridge } from './isolated-host.mjs';

const enabled = process.argv[2] === 'true';
const originalWrite = process.stdout.write.bind(process.stdout);
const messages = [];
let pending = '';
process.stdout.write = chunk => {
  pending += String(chunk);
  let end;
  while ((end = pending.indexOf('\n')) >= 0) {
    messages.push(JSON.parse(pending.slice(0, end)));
    pending = pending.slice(end + 1);
  }
  return true;
};
let nextId = 1;
const send = (method, params) => {
  const id = nextId++;
  bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  return id;
};
const wait = async predicate => {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const match = messages.find(predicate);
    if (match) return match;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out: ' + JSON.stringify(messages));
};
const options = { instructions: 'Synthetic workspace instructions', permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'ask', providerOptions: { autoApprove: enabled, acpLaunchSpec: { displayName: 'Fake', command: process.execPath, args: [fileURLToPath(new URL('./fake-acp.mjs', import.meta.url))], env: { FAKE_NATIVE_PROMPT: String(enabled), FAKE_FORK: String(enabled) } } } };
const response = id => wait(m => m.method === undefined && m.id === id);
const fork = (threadId, settings, extra = {}) => send('thread/fork', {
  threadId, sourceProviderThreadId: 'fake-session', cwd: process.cwd(),
  instructionMode: 'append', options: settings, ...extra,
});
try {
  const init = send('initialize', { protocolVersion: 1, client: { name: 'test', version: '1' } });
  assert.ok((await response(init)).result);
  const start = send('thread/start', { threadId: 'thread', cwd: process.cwd(), instructionMode: 'append', options });
  const started = await response(start);
  assert.ok(started.result?.providerThreadId, JSON.stringify(started));
  send('turn/start', { threadId: 'thread', providerThreadId: started.result.providerThreadId, clientRequestId: 'creq_23456789ab', input: [{ type: 'text', text: 'test' }], options });
  if (!enabled) {
    const interaction = await wait(m => m.method === 'interaction/request');
    bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: interaction.id, result: { decision: 'allow_once', grantedPermissions: null } }));
  }
  await wait(m => JSON.stringify(m).includes('optionId'));
  assert.equal(messages.some(m => m.method === 'interaction/request'), !enabled);
  assert.match(JSON.stringify(messages), /yes/);
  assert.match(JSON.stringify(messages), /"type":"backgroundTask"/);
  assert.match(JSON.stringify(messages), /"familyId":"fake-session\/task-1"/);
  assert.match(JSON.stringify(messages), /"Outside of sandbox"/);

  await wait(m => m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
  if (enabled) {
    const childOptions = {
      ...options,
      providerOptions: { ...options.providerOptions, autoApprove: false, subagentsDisabled: true },
    };
    const child = 'forked-thread';
    const agent = childOptions.providerOptions.acpLaunchSpec;
    const failed = await response(fork(child, { ...childOptions, providerOptions: { ...childOptions.providerOptions,
      acpLaunchSpec: { ...agent, env: { ...agent.env, FAKE_FAIL_FIRST_FORK: 'true' } },
    } }));
    assert.equal(isSubagentsDisabled(child), false);
    assert.match(failed.error?.message ?? '', /synthetic fork failure/i);

    // The source still has its original provider session and permission settings.
    messages.length = 0;
    send('turn/start', {
      threadId: 'thread', providerThreadId: started.result.providerThreadId,
      clientRequestId: 'creq_3456789abc', input: [{ type: 'text', text: 'subagent-test' }], options,
    });
    const competing = await response(send('turn/start', {
      threadId: 'thread', providerThreadId: started.result.providerThreadId,
      clientRequestId: 'creq_9abcdefghj', input: [{ type: 'text', text: 'synthetic competing turn' }], options: childOptions,
    }));
    assert.match(competing.error?.message ?? '', /turn is already active/i);
    const collision = await response(fork('thread', childOptions));
    assert.match(collision.error?.message ?? '', /destination threadId is already in use/);
    await wait(m => m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    assert.match(JSON.stringify(messages), /optionId.*yes/);
    assert.ok(!messages.some(m => m.method === 'interaction/request'));

    const setup = fork(child, childOptions);
    assert.ok(isSubagentsDisabled(child));
    const duplicate = fork(child, options);
    assert.match((await response(duplicate)).error?.message ?? '', /destination threadId is already in use/);
    const providerThreadId = (await response(setup)).result?.providerThreadId;
    assert.equal(providerThreadId, 'fake-fork-session');

    for (const [index, text] of ['child-first subagent-test', 'child-second regular-tool-test'].entries()) {
      messages.length = 0;
      const input = [{ type: 'text', text }];
      if (index === 0) input.push({ type: 'text', text: '<system_instructions>Synthetic user note.</system_instructions>' });
      send('turn/start', { threadId: child, providerThreadId,
        clientRequestId: ['creq_6789abcdef', 'creq_789abcdefg'][index],
        input, options: { ...childOptions, providerOptions: {
          ...childOptions.providerOptions, subagentsDisabled: undefined,
        } } });
      const occupied = await response(fork(child, options));
      assert.match(occupied.error?.message ?? '', /destination threadId is already in use/);
      if (index === 1) {
        const manual = await wait(m => m.method === 'interaction/request');
        bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: manual.id, result: { decision: 'deny', grantedPermissions: null } }));
      }
      await wait(m => m.params?.threadId === child && m.params.deltas?.some(d => d.kind === 'turn.boundary'));
      if (index === 0) {
        assert.match(JSON.stringify(messages), /optionId.*no/);
        assert.ok(!messages.some(m => m.method === 'interaction/request'));
      }
    }
    for (const method of ['thread/stop', 'thread/discard']) {
      assert.ok((await response(send(method, { threadId: child, providerThreadId, intent: 'release', activeTurnId: null }))).result?.ok);
      assert.equal(isSubagentsDisabled(child), false);
      assert.equal((await response(fork(child, childOptions))).result?.providerThreadId, providerThreadId);
    }
    messages.length = 0;
    send('turn/start', { threadId: child, providerThreadId, clientRequestId: 'creq_89abcdefgh',
      input: [{ type: 'text', text: 'child-enabled subagent-test' }],
      options: { ...options, providerOptions: { ...options.providerOptions, providerSubagentsEnabled: true } },
    });
    await wait(m => m.params?.threadId === child && m.params.deltas?.some(d => d.kind === 'turn.boundary'));
    assert.match(JSON.stringify(messages), /optionId.*yes/);
    assert.ok(!messages.some(m => m.method === 'interaction/request'));
    const release = () => response(send('thread/stop', { threadId: child, providerThreadId, intent: 'release', activeTurnId: null }));
    assert.ok((await release()).result?.ok);
    const resume = await response(send('thread/resume', { threadId: child, providerThreadId,
      cwd: process.cwd(), instructionMode: 'append', options: childOptions }));
    assert.equal(resume.result?.providerThreadId, providerThreadId);
    for (const [index, text] of ['resumed-child fail-prompt', 'resumed-child subagent-test'].entries()) {
      messages.length = 0;
      send('turn/start', { threadId: child, providerThreadId, options: childOptions,
        clientRequestId: ['creq_abcdefghjk', 'creq_bcdefghjkm'][index], input: [{ type: 'text', text }] });
      if (!index) await wait(m => m.params?.deltas?.some(d => d.kind === 'provider.error'));
      else {
        await wait(m => m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
        assert.match(JSON.stringify(messages), /optionId.*no/);
      }
    }
    assert.ok((await release()).result?.ok);
    const marker = join(process.env.BB_ANTIGRAVITY_TASK_STATE_DIR, 'waiting-for-fork');
    const launch = options.providerOptions.acpLaunchSpec;
    const held = fork(child, { permissionMode: 'full', permissionScope: 'full', approvalReviewer: null,
      permissionEscalation: null, providerOptions: { ...childOptions.providerOptions,
      acpLaunchSpec: { ...launch, env: { ...launch.env, FAKE_HOLD_FORK_FILE: marker } },
    } });
    await wait(() => existsSync(marker));
    assert.ok((await release()).result?.ok);
    assert.ok((await response(held)).error);
    assert.equal(isSubagentsDisabled(child), false);
    assert.equal((await response(fork(child, options))).result?.providerThreadId, providerThreadId);
    const checkpoint = await response(fork('checkpoint-fork', options, { sourceProviderCheckpointId: 'cp-1' }));
    assert.match(checkpoint.error?.message ?? '', /only tip forks are supported/i);
  } else {
    const unsupported = await response(fork('unsupported-fork', options));
    assert.match(unsupported.error?.message ?? '', /does not advertise session\/fork support/i);
  }

  if (!enabled) {
    for (const [index, scenario] of ['quota-test', 'denial-test'].entries()) {
      messages.length = 0;
      send('turn/start', { threadId: 'thread', providerThreadId: started.result.providerThreadId,
        clientRequestId: ['creq_456789abcd', 'creq_56789abcde'][index], input: [{ type: 'text', text: scenario }], options });
      if (scenario === 'denial-test') {
        const request = await wait(m => m.method === 'interaction/request');
        bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { decision: 'deny', grantedPermissions: null } }));
      }
      await wait(m => m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
      const deltas = messages.flatMap(m => m.params?.deltas || []);
      if (scenario === 'quota-test') {
        assert.equal(deltas.find(d => d.kind === 'turn.boundary').status, 'failed', JSON.stringify(deltas));
        assert.equal(deltas.find(d => d.kind === 'provider.error').errorInfo.category, 'rate-limit');
        assert.ok(deltas.find(d => d.kind === 'provider.rateLimits').rateLimits.windows[0].resetsAtMs > Date.now());
      } else {
        assert.ok(deltas.some(d => d.kind === 'item.textClose' && d.text === 'Permission to run the command was denied.'), JSON.stringify(messages));
      }
    }
  }

  bridge.onClose?.();
  originalWrite('verified\n');
} catch (error) {
  process.stderr.write(String(error.stack || error) + '\n');
  bridge.onClose?.();
  process.exitCode = 1;
}
