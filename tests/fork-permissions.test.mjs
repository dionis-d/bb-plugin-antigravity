import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const steer = { providerThreadId: 'fork', expectedTurnId: 'active', clientRequestId: 'creq_23456789ab', input: [] };
  assert.equal(transform('turn/steer', steer, full).permissionMode, 'accept-edits');
  assert.equal(transform('turn/steer', steer, denyEscalation).permissionEscalation, 'deny');
  assert.equal(controller.usesRestrictedFullAccess(threadId), true);
});

for (const [name, method, policy, disabled, cases] of [
  ['restricted Full access', 'thread/fork', full, true, [['native', 'refuse'], ['ordinary', 'permit'], ['allow-only', 'unavailable']]],
  ['ordinary Full access', 'thread/fork', full, false, [['native', 'permit'], ['ordinary', 'permit']]],
  ['existing workflow with Full access', 'thread/start', full, false, [['outside-write', 'written'], ['native', 'permit']]],
  ['existing workflow with disabled agents', 'thread/start', full, true, [['outside-write', 'restricted'], ['native', 'refuse']]],
  ['host denies escalation', 'thread/fork', denyEscalation, true, [['ordinary', 'refuse'], ['queue-test', 'refuse']]],
]) {
  test(`session permissions with ${name}`, { timeout: 45000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'acp-policy-'));
    const outside = join(home, 'outside.txt');
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const host = spawn(process.execPath, ['--experimental-strip-types', fixture('./health-bridge-fixture.mjs'), '--interactive'], {
      stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
      env: { ...process.env, USERPROFILE: home, HOME: home },
    });
    const closed = new Promise(resolve => host.once('close', resolve));
    t.after(async () => { host.stdin.end(); await closed; });
    const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
    const send = message => host.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const next = async () => {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'bridge closed before replying');
      const message = JSON.parse(value);
      return message;
    };
    const response = async id => {
      for (;;) {
        const message = await next();
        if (!message.method && message.id === id) return message;
      }
    };
    const options = { ...policy, providerOptions: { subagentsDisabled: disabled, autoApprove: policy === denyEscalation,
      acpLaunchSpec: { displayName: 'Synthetic ACP', command: process.execPath, args: [fixture('./fork-permissions-acp.mjs')], env: { SYNTHETIC_WRITE_PATH: outside } },
    } };
    const threadId = 'child';
    send({ id: 1, method: 'initialize', params: { protocolVersion: 1, client: { name: 'test', version: '1' } } });
    while ((await next()).id !== 1) {}
    send({ id: 2, method, params: { threadId, sourceProviderThreadId: 'synthetic-source', cwd: process.cwd(), instructionMode: 'append', options } });
    const fork = await response(2);
    assert.ok(fork.result, JSON.stringify(fork));
    const providerThreadId = fork.result.providerThreadId;
    if (policy === denyEscalation) {
      // Pass local transcript validation, then make the SDK reject the compact.
      const logs = join(home, '.gemini', 'antigravity-cli', 'brain', providerThreadId, '.system_generated', 'logs');
      mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, 'transcript.jsonl'), '{}\n');
      send({ id: 90, method: 'turn/start', params: { threadId, providerThreadId, clientRequestId: 'creq_3456789abc',
        input: [{ type: 'text', text: '/compact', mentions: [{ start: 0, end: 8, resource: {
          kind: 'command', trigger: '/', name: 'compact', source: 'command', origin: 'builtin', label: 'compact', argumentHint: null,
        } }] }],
        options: { ...options, permissionMode: 'auto', approvalReviewer: 'automatic',
          providerOptions: { ...options.providerOptions, subagentsDisabled: false } },
      } });
      assert.match((await response(90)).error?.message ?? '', /does not support permission mode "auto"/);
      // Restored options must reach the SDK's stale-turn check.
      send({ id: 91, method: 'turn/steer', params: { threadId, providerThreadId, expectedTurnId: 'idle',
        clientRequestId: 'creq_3456789abd', input: [], options } });
      assert.match((await response(91)).error?.message ?? '', /no active turn/i);
    }
    for (const [index, [text, expected]] of cases.entries()) {
      send({ id: 3 + index, method: 'turn/start', params: { threadId, providerThreadId,
        clientRequestId: 'creq_23456789a' + (index + 2), input: [{ type: 'text', text }], options,
      } });
      if (policy === full && text === 'native') {
        // A steer arriving before the first permission request must not change its decision.
        send({ id: 120, method: 'turn/steer', params: { threadId, providerThreadId, expectedTurnId: 'active',
          clientRequestId: 'creq_56789abcde', input: [{ type: 'text', text: 'ordinary' }],
          options: { ...options, providerOptions: { ...options.providerOptions, subagentsDisabled: !disabled } },
        } });
      }
      let sawRejectedSteer = false;
      let answer = '';
      let interactions = 0;
      for (;;) {
        const message = await next();
        if (message.id === 120) {
          assert.match(message.error?.message ?? '', /send this input as a new turn/);
          sawRejectedSteer = true;
        }
        if (message.method === 'interaction/request') {
          interactions++;
          if (text === 'queue-test') {
            const changes = [
              { ...options, ...full }, { ...options, permissionEscalation: 'ask' },
              { ...options, providerOptions: { ...options.providerOptions, autoApprove: false } },
              { ...options, providerOptions: { ...options.providerOptions, subagentsDisabled: false } },
            ];
            for (const [i, changed] of changes.entries()) {
              send({ id: 100 + i, method: 'turn/steer', params: { threadId, providerThreadId, expectedTurnId: 'active',
                clientRequestId: 'creq_3456789abc', input: [{ type: 'text', text: 'native' }], options: changed } });
              assert.match((await response(100 + i)).error?.message ?? '', /send this input as a new turn/);
            }
            send({ id: 110, method: 'turn/steer', params: { threadId, providerThreadId, expectedTurnId: 'active',
              clientRequestId: 'creq_456789abcd', input: [{ type: 'text', text: 'native' }], options } });
            const reply = await response(110);
            assert.ok(reply.result, JSON.stringify(reply));
          } else {
            send({ id: message.id, result: { decision: 'deny', grantedPermissions: null } });
          }
        }
        const deltas = message.params?.deltas ?? [];
        for (const delta of deltas) {
          if (delta.kind === 'item.textDelta' && delta.channel === 'agentMessage') answer += delta.text;
        }
        if (deltas.some(delta => delta.kind === 'turn.boundary')) break;
      }
      if (policy === full && text === 'native') assert.ok(sawRejectedSteer);
      assert.equal(answer, expected, text);
      if (text === 'outside-write') {
        assert.equal(existsSync(outside), !disabled);
        if (!disabled) assert.equal(readFileSync(outside, 'utf8'), 'synthetic');
      }
      assert.equal(interactions, policy === denyEscalation ? 1 : 0, text);
    }
  });
}
