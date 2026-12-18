import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
let heldPrompt;
let promptSession;
let forkRequest;
let currentSession;
const control = process.env.FORK_CONTROL;
function permission(id, sessionId) {
  send({ id, method: 'session/request_permission', params: { sessionId,
    toolCall: { toolCallId: 'fork-tool', kind: 'other', title: 'invoke_subagent' },
    options: [{ optionId: 'permit', kind: 'allow_once', name: 'Allow' },
      { optionId: 'session', kind: 'allow_always', name: 'Allow for session' },
      { optionId: 'refuse', kind: 'reject_once', name: 'Deny' }],
  } });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (process.env.TRACE_HANDOFF && method?.startsWith('session/')) {
    appendFileSync(join(process.cwd(), 'handoff.jsonl'), JSON.stringify({ method, pid: process.pid, sessionId: params.sessionId }) + '\n');
  }
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: process.env.NO_RESTORE !== 'true', sessionCapabilities: { fork: {}, close: {} } } } });
  } else if (control && method === 'session/load' && existsSync(join(control, 'fail-load'))) {
    send({ id, error: { code: -32000, message: 'Synthetic restore failure' } });
  } else if (control && method === 'session/fork') {
    forkRequest = id;
    permission('fork-permission', params.sessionId);
  } else if (control && id === 'fork-permission') {
    writeFileSync(join(control, 'fork-permission.json'), JSON.stringify({ currentSession, decision: result?.outcome?.optionId }));
    const timer = setInterval(() => {
      if (!existsSync(join(control, 'finish'))) return;
      clearInterval(timer);
      send({ id: forkRequest, result: { sessionId: randomUUID() } });
    }, 10);
  } else if (process.env.TRACE_HANDOFF && method === 'session/fork') {
    send({ id, result: { sessionId: randomUUID() } });
  } else if (method === 'session/new' || method === 'session/fork') {
    currentSession = randomUUID();
    send({ id, result: { sessionId: currentSession } });
  } else if (method === 'session/load') {
    currentSession = params.sessionId;
    if (control && existsSync(join(control, 'hold-load'))) {
      writeFileSync(join(control, 'loading'), currentSession);
      const timer = setInterval(() => {
        if (!existsSync(join(control, 'resume'))) return;
        clearInterval(timer);
        send({ id, result: {} });
      }, 10);
    } else send({ id, result: {} });
  } else if (method === 'session/prompt') {
    const text = params.prompt.at(-1).text;
    if (text === '/compact') continue; // Release while the ACP prompt is still pending.
    heldPrompt = id;
    promptSession = params.sessionId;
    if (text === 'request grant') {
      permission('source-permission', promptSession);
      continue;
    }
    if (control) {
      send({ id, result: { stopReason: currentSession === params.sessionId ? 'end_turn' : 'cancelled' } });
      continue;
    }
    send({ method: 'session/request_permission', id: 'permission', params: {
      sessionId: params.sessionId, toolCall: { toolCallId: 'sample', kind: 'other', title: 'Synthetic check' },
      options: [{ optionId: 'deny', kind: 'reject_once', name: 'Deny' }],
    } });
  } else if (id === 'source-permission') {
    send({ id: heldPrompt, result: { stopReason: 'end_turn' } });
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
