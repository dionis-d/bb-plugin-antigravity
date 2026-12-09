import assert from 'node:assert/strict';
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
const send = (id, method, params) => bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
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
try {
  send(1, 'initialize', { protocolVersion: 1, client: { name: 'test', version: '1' } });
  assert.ok((await wait(m => m.id === 1)).result);
  send(2, 'thread/start', { threadId: 'thread', cwd: process.cwd(), instructionMode: 'append', options });
  const started = await wait(m => m.id === 2);
  assert.ok(started.result?.providerThreadId, JSON.stringify(started));
  send(3, 'turn/start', { threadId: 'thread', providerThreadId: started.result.providerThreadId, clientRequestId: 'creq_23456789ab', input: [{ type: 'text', text: 'test' }], options });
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

  if (enabled) {
    await wait(m => m.params?.deltas?.some(delta => delta.kind === 'turn.boundary'));
    const subagentOptions = {
      ...options,
      providerOptions: { ...options.providerOptions, subagentsDisabled: true },
    };
    send(4, 'turn/start', {
      threadId: 'thread',
      providerThreadId: started.result.providerThreadId,
      clientRequestId: 'creq_3456789abc',
      input: [{ type: 'text', text: 'subagent-test' }],
      options: subagentOptions,
    });
    await wait(m => JSON.stringify(m).includes('\\"optionId\\":\\"no\\"'));
    send(5, 'thread/fork', {
      threadId: 'forked-thread',
      sourceProviderThreadId: started.result.providerThreadId,
      cwd: process.cwd(),
      instructionMode: 'append',
      options,
    });
    const forked = await wait(m => m.id === 5);
    assert.equal(forked.result?.providerThreadId, 'fake-fork-session');
    send(6, 'thread/fork', {
      threadId: 'checkpoint-fork',
      sourceProviderThreadId: started.result.providerThreadId,
      sourceProviderCheckpointId: 'cp-1',
      cwd: process.cwd(),
      instructionMode: 'append',
      options,
    });
    const checkpointFork = await wait(m => m.id === 6);
    assert.match(checkpointFork.error?.message ?? '', /only tip forks are supported/i);
  } else {
    send(5, 'thread/fork', {
      threadId: 'unsupported-fork',
      sourceProviderThreadId: started.result.providerThreadId,
      cwd: process.cwd(),
      instructionMode: 'append',
      options,
    });
    const unsupportedFork = await wait(m => m.id === 5);
    assert.match(unsupportedFork.error?.message ?? '', /does not advertise session\/fork support/i);
  }

  if (!enabled) {
    await wait(m => m.params?.deltas?.some(d => d.kind === 'turn.boundary'));
    for (const [index, scenario] of ['quota-test', 'denial-test'].entries()) {
      messages.length = 0;
      send(5 + index, 'turn/start', { threadId: 'thread', providerThreadId: started.result.providerThreadId,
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
