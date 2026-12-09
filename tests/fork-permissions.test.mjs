import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSubagentController } from '../subagents.ts';

const fixture = name => fileURLToPath(new URL(name, import.meta.url));
const full = { permissionMode: 'full', permissionScope: 'full', approvalReviewer: null, permissionEscalation: null };
const denyEscalation = { permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'deny' };

test('fork and queued steer use the SDK workspace policy when native subagents are disabled', () => {
  const controller = createSubagentController();
  const threadId = 'child';
  function transform(method, params, options) {
    const request = { method, params: { ...params, threadId, options } };
    return controller.rememberAndTransformRequest(JSON.stringify(request), request).parsed.params.options;
  }
  const fork = transform('thread/fork', { cwd: process.cwd(), sourceProviderThreadId: 'source', instructionMode: 'append' },
    { ...full, providerOptions: { subagentsDisabled: true } });
  assert.equal(fork.permissionMode, 'accept-edits');
  const restore = controller.snapshotSubagentThread(threadId);
  const steer = { providerThreadId: 'fork', expectedTurnId: 'active', clientRequestId: 'creq_23456789ab', input: [] };
  assert.equal(transform('turn/steer', steer, full).permissionMode, 'accept-edits');
  assert.equal(transform('turn/steer', steer, denyEscalation).permissionEscalation, 'deny');
  assert.equal(controller.usesRestrictedFullAccess(threadId), false);
  restore();
  assert.equal(controller.usesRestrictedFullAccess(threadId), true);
});

for (const [name, policy, disabled, cases] of [
  ['restricted Full access', full, true, [['native', 'refuse'], ['ordinary', 'permit'], ['allow-only', 'unavailable']]],
  ['ordinary Full access', full, false, [['native', 'permit'], ['ordinary', 'permit']]],
  ['host denies escalation', denyEscalation, true, [['ordinary', 'refuse']]],
]) {
  test(`fork permissions with ${name}`, { timeout: 20000 }, async t => {
    const host = spawn(process.execPath, ['--experimental-strip-types', fixture('./health-bridge-fixture.mjs'), '--interactive'], {
      stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    });
    const closed = new Promise(resolve => host.once('close', resolve));
    t.after(async () => { host.stdin.end(); await closed; });
    const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
    const send = message => host.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const next = async () => {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'bridge closed before replying');
      const message = JSON.parse(value);
      assert.equal(message.error, undefined, JSON.stringify(message));
      return message;
    };
    const options = { ...policy, providerOptions: { subagentsDisabled: disabled, autoApprove: policy === denyEscalation,
      acpLaunchSpec: { displayName: 'Synthetic ACP', command: process.execPath, args: [fixture('./fork-permissions-acp.mjs')], env: {} },
    } };
    const threadId = 'child';
    send({ id: 1, method: 'initialize', params: { protocolVersion: 1, client: { name: 'test', version: '1' } } });
    while ((await next()).id !== 1) {}
    send({ id: 2, method: 'thread/fork', params: { threadId, sourceProviderThreadId: 'synthetic-source', cwd: process.cwd(), instructionMode: 'append', options } });
    let fork;
    do { fork = await next(); } while (fork.id !== 2);
    const providerThreadId = fork.result.providerThreadId;
    for (const [index, [text, expected]] of cases.entries()) {
      send({ id: 3 + index, method: 'turn/start', params: { threadId, providerThreadId,
        clientRequestId: 'creq_23456789a' + (index + 2), input: [{ type: 'text', text }], options,
      } });
      let answer = '';
      let interactions = 0;
      for (;;) {
        const message = await next();
        if (message.method === 'interaction/request') {
          interactions++;
          send({ id: message.id, result: { decision: 'deny', grantedPermissions: null } });
        }
        const deltas = message.params?.deltas ?? [];
        for (const delta of deltas) {
          if (delta.kind === 'item.textDelta' && delta.channel === 'agentMessage') answer += delta.text;
        }
        if (deltas.some(delta => delta.kind === 'turn.boundary')) break;
      }
      assert.equal(answer, expected, text);
      assert.equal(interactions, policy === denyEscalation ? 1 : 0, text);
    }
  });
}
