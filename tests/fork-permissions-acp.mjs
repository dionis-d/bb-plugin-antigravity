import { createInterface } from 'node:readline';

const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
let prompt;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, error } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } } });
  } else if (method === 'session/fork' || method === 'session/new') {
    send({ id, result: { sessionId: '12345678-1234-1234-1234-123456789012' } });
  } else if (method === 'session/prompt') {
    prompt = { id, sessionId: params.sessionId };
    const text = params.prompt.at(-1).text;
    if (text === 'outside-write') {
      send({ id: 'write', method: 'fs/write_text_file', params: {
        sessionId: prompt.sessionId, path: process.env.SYNTHETIC_WRITE_PATH, content: 'synthetic',
      } });
      continue;
    }
    const title = ['ordinary', 'queue-test'].includes(text) ? 'synthetic_lookup' : 'invoke_subagent';
    const options = [{ optionId: 'permit', kind: 'allow_once', name: 'Allow' }];
    if (text !== 'allow-only') options.push({ optionId: 'refuse', kind: 'reject_once', name: 'Deny' });
    send({ id: 'permission', method: 'session/request_permission', params: {
      sessionId: prompt.sessionId, toolCall: { toolCallId: 'sample', title, kind: 'other' }, options,
    } });
  } else if (id === 'permission' || id === 'write') {
    const outcome = id === 'write' ? (error ? 'restricted' : 'written') : error ? 'unavailable' : result.outcome.optionId ?? 'cancelled';
    if (outcome !== 'cancelled') send({ method: 'session/update', params: { sessionId: prompt.sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: outcome },
    } } });
    send({ id: prompt.id, result: { stopReason: 'end_turn' } });
  } else if (id !== undefined) {
    send({ id, result: {} });
  }
}
