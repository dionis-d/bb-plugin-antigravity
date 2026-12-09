import { createInterface } from 'node:readline';

const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
let prompt;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, error } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } } });
  } else if (method === 'session/fork') {
    send({ id, result: { sessionId: 'synthetic-fork' } });
  } else if (method === 'session/prompt') {
    prompt = { id, sessionId: params.sessionId };
    const text = params.prompt.at(-1).text;
    const title = text === 'ordinary' ? 'synthetic_lookup' : 'invoke_subagent';
    const options = [{ optionId: 'permit', kind: 'allow_once', name: 'Allow' }];
    if (text !== 'allow-only') options.push({ optionId: 'refuse', kind: 'reject_once', name: 'Deny' });
    send({ id: 'permission', method: 'session/request_permission', params: {
      sessionId: prompt.sessionId, toolCall: { toolCallId: 'sample', title, kind: 'other' }, options,
    } });
  } else if (id === 'permission') {
    const outcome = error ? 'unavailable' : result.outcome.optionId;
    send({ method: 'session/update', params: { sessionId: prompt.sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: outcome },
    } } });
    send({ id: prompt.id, result: { stopReason: 'end_turn' } });
  } else if (id !== undefined) {
    send({ id, result: {} });
  }
}
