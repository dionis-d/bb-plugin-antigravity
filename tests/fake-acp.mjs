import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
const nativePrompt = process.env.FAKE_NATIVE_PROMPT === 'true';
const forkSupported = process.env.FAKE_FORK === 'true';
const instructions = 'Synthetic workspace instructions';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
let promptId;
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
    assert.equal(m.params._meta?.antigravity?.systemPrompt?.append, nativePrompt ? instructions : undefined);
    reply(m.id, { sessionId: 'fake-session' });
  }
  if (m.method === 'session/fork') reply(m.id, { sessionId: 'fake-fork-session' });
  if (m.method === 'session/close') reply(m.id, {});
  if (m.method === 'session/load') reply(m.id, {});
  if (m.method === 'session/prompt') {
    if (!promptId) assert.equal(JSON.stringify(m.params.prompt).includes(instructions), !nativePrompt);
    promptId = m.id;
    const promptText = Array.isArray(m.params?.prompt) ? m.params.prompt.map(p => p.text || '').join('\n') : '';
    if (promptText.includes('subagent-test')) {
      send({
        jsonrpc: '2.0',
        id: 200,
        method: 'session/request_permission',
        params: {
          sessionId: 'fake-session',
          toolCall: { toolCallId: 'sub-tool', title: 'invoke_subagent', kind: 'other', rawInput: { TypeName: 'research', Role: 'Researcher', Prompt: 'hi' } },
          options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
        },
      });
      return;
    }
    send({ jsonrpc: '2.0', id: 100, method: 'session/request_permission', params: { sessionId: 'fake-session', toolCall: { toolCallId: 'tool', title: 'Run command', kind: 'execute' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] } });
  }
  if ((m.id === 100 || m.id === 200) && m.result) {
    if (m.id === 100) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'fake-session',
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
          sessionId: 'fake-session',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'bg-call-1',
            status: 'completed',
            content: [{ type: 'content', content: { type: 'text', text: 'Tool is running as a background task with task id: fake-session/task-1\nTask Description: Dry-run release check\n' } }],
          },
        },
      });
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fake-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(m.result) + (m.id === 100 ? '\nTask id "fake-session/task-1" finished with result: ok' : '') } } } });
    reply(promptId, { stopReason: 'end_turn' });
  }
});
