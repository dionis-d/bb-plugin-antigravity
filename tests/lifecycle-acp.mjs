import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
let heldPrompt;
let promptSession;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, close: {} } } } });
  } else if (method === 'session/new' || method === 'session/fork') {
    send({ id, result: { sessionId: randomUUID() } });
  } else if (method === 'session/prompt') {
    const text = params.prompt.at(-1).text;
    if (text === '/compact') continue; // Release while the ACP prompt is still pending.
    heldPrompt = id;
    promptSession = params.sessionId;
    send({ method: 'session/request_permission', id: 'permission', params: {
      sessionId: params.sessionId, toolCall: { toolCallId: 'sample', kind: 'other', title: 'Synthetic check' },
      options: [{ optionId: 'deny', kind: 'reject_once', name: 'Deny' }],
    } });
  } else if (id === 'permission') {
    send({ id: heldPrompt, result: { stopReason: 'end_turn' } });
    setTimeout(() => send({ method: 'session/update', params: {
      sessionId: promptSession,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Agent follow-up' } },
    } }), 100);
  } else if (id !== undefined) {
    send({ id, result: {} });
  }
}
