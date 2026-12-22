import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const nativePrompt = process.env.FAKE_NATIVE_PROMPT === 'true';
const forkSupported = (process.env.FAKE_FORK_FILE
  ? readFileSync(process.env.FAKE_FORK_FILE, 'utf8')
  : process.env.FAKE_FORK) === 'true';
const instructions = 'Synthetic workspace instructions';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
let promptId;
let promptSession;
let freshSource = false;
let rejectFirstFork = process.env.FAKE_FAIL_FIRST_FORK === 'true';
const update = update => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: promptSession, update } });
const tool = { toolCallId: 'cmd', title: 'run_command', kind: 'execute', rawInput: { CommandLine: 'echo test' } };

createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') reply(m.id, {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      ...(forkSupported ? { sessionCapabilities: { fork: {}, close: {}, load: {} } } : {}),
      _meta: { antigravity: { systemPrompt: { append: nativePrompt } } },
    },
    agentInfo: { name: 'fake', version: '1' },
  });
  if (m.method === 'session/new') {
    freshSource = true;
    assert.equal(m.params._meta?.antigravity?.systemPrompt?.append, nativePrompt ? instructions : undefined);
    reply(m.id, { sessionId: 'fake-session' });
  }
  if (m.method === 'session/fork' && process.env.FAKE_HOLD_FORK_FILE) {
    send({ jsonrpc: '2.0', id: 'setup-permission', method: 'session/request_permission', params: {
      sessionId: m.params.sessionId, toolCall: { toolCallId: 'setup-tool', title: 'invoke_subagent', kind: 'other' },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
    } });
    return;
  }
  if (m.method === 'session/fork') {
    if (rejectFirstFork) {
      rejectFirstFork = false;
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Synthetic fork failure' } });
    } else reply(m.id, { sessionId: 'fake-fork-session' });
  }
  if (m.method === 'session/close') reply(m.id, {});
  if (m.method === 'session/load') reply(m.id, {});
  if (m.id === 'setup-permission' && m.result) {
    assert.equal(m.result.outcome.optionId, 'no');
    writeFileSync(process.env.FAKE_HOLD_FORK_FILE, 'waiting');
  }
  if (m.method === 'session/prompt') {
    promptSession = m.params.sessionId;
    if (promptSession === 'fake-session') {
      const instructionCount = JSON.stringify(m.params.prompt).split(instructions).length - 1;
      assert.equal(instructionCount, freshSource && !nativePrompt && !promptId ? 1 : 0);
    }
    promptId = m.id;
    const promptText = Array.isArray(m.params?.prompt) ? m.params.prompt.map(p => p.text || '').join('\n') : '';
    if (promptText.includes('resumed-child')) {
      assert.equal(m.params.prompt.length, 2);
      assert.match(m.params.prompt[0].text, /Native Antigravity subagent tools/);
      if (promptText.includes('fail-prompt')) {
        send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Synthetic prompt failure' } });
        return;
      }
    }
    if (promptText.includes('child-first')) {
      assert.equal(m.params.prompt.length, 3);
      assert.match(m.params.prompt[0].text, /^<system_instructions>\nNative Antigravity subagent tools/);
      assert.ok(!m.params.prompt[0].text.includes(instructions));
      assert.ok(!m.params.prompt[0].text.includes('Synthetic user note.'));
      assert.equal(m.params.prompt[2].text, '<system_instructions>Synthetic user note.</system_instructions>');
      assert.equal(m.params.prompt[1].text, 'child-first subagent-test');
    }
    if (promptText.includes('child-second') || promptText.includes('child-enabled')) assert.equal(m.params.prompt.length, 1);
    if (promptText.includes('quota-test')) {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking the files.\n\u26a0 Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h53m16s.\n' } });
      reply(promptId, { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
      return;
    }
    if (promptText.includes('denial-test')) {
      update({ sessionUpdate: 'tool_call', ...tool, status: 'pending' });
      send({ jsonrpc: '2.0', id: 300, method: 'session/request_permission', params: { sessionId: promptSession, toolCall: tool, options: [{ optionId: 'no', name: 'Deny', kind: 'reject_once' }] } });
      return;
    }
    if (promptText.includes('subagent-test')) {
      send({
        jsonrpc: '2.0',
        id: 200,
        method: 'session/request_permission',
        params: {
          sessionId: promptSession,
          toolCall: { toolCallId: 'sub-tool', title: 'invoke_subagent', kind: 'other', rawInput: { TypeName: 'research', Role: 'Researcher', Prompt: 'hi' } },
          options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
        },
      });
      return;
    }
    send({ jsonrpc: '2.0', id: 100, method: 'session/request_permission', params: { sessionId: promptSession, toolCall: { toolCallId: 'tool', title: 'Run command', kind: 'execute' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] } });
  }
  if (m.id === 300 && m.result) {
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'failed' });
    reply(promptId, { stopReason: 'end_turn' });
  }
  if ((m.id === 100 || m.id === 200) && m.result) {
    if (m.id === 100) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: promptSession,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'bg-call-1',
            title: 'run_command',
            kind: 'execute',
            status: 'in_progress',
            rawInput: { CommandLine: 'bun run release:prod:check', toolSummary: 'Dry-run release check', BypassSandbox: true },
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: promptSession,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'bg-call-1',
            status: 'completed',
            content: [{ type: 'content', content: { type: 'text', text: 'Tool is running as a background task with task id: fake-session/task-1\nTask Description: Dry-run release check\n' } }],
          },
        },
      });
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: promptSession, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(m.result) + (m.id === 100 ? '\nTask id "fake-session/task-1" finished with result: ok' : '') } } } });
    reply(promptId, { stopReason: 'end_turn' });
  }
});
