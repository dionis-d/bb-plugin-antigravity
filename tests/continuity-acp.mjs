// Disk-backed ACP fixture. Each restarted bridge must restore the selected session.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const root = process.argv[2];
const source = '00000000-0000-4000-8000-000000000001';
const fork = '00000000-0000-4000-8000-000000000002';
const file = id => join(root, id);
const loaded = new Set();
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const sid = params?.sessionId;
  let result = {};
  switch (method) {
    case 'initialize':
      result = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, close: {} } } };
      break;
    case 'session/new':
      writeFileSync(file(source), '{}', { flag: 'wx' });
      loaded.add(source);
      result = { sessionId: source };
      break;
    case 'session/fork':
      copyFileSync(file(sid), file(fork));
      loaded.add(fork);
      result = { sessionId: fork };
      break;
    case 'session/load': {
      const facts = JSON.parse(readFileSync(file(sid)));
      if (process.argv[3] === 'lose-private-on-load') {
        delete facts.amber;
        delete facts.blue;
        writeFileSync(file(sid), JSON.stringify(facts));
      }
      loaded.add(sid);
      break;
    }
    case 'session/prompt': {
      if (!loaded.has(sid)) throw new Error('Prompt before restore');
      const facts = JSON.parse(readFileSync(file(sid)));
      const text = params.prompt.map(part => part.text).join(' ');
      const store = /Remember that the (\w+) code is ([0-9a-f]{24})\./.exec(text);
      let answer;
      if (store) {
        facts[store[1]] = store[2];
        writeFileSync(file(sid), JSON.stringify(facts));
        answer = 'OK';
      } else {
        if (/[a-f0-9]{24}/.test(text)) throw new Error('Marker in recall question');
        if (process.argv[3] === 'leak' && text.includes('amber, and blue')) {
          Object.assign(facts, JSON.parse(readFileSync(file(sid === source ? fork : source))));
        }
        answer = text.includes('amber, and blue')
          ? ['shared', 'amber', 'blue'].map(key => facts[key] ?? 'UNKNOWN').join(' ')
          : facts.shared;
      }
      send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } } } });
      result = { stopReason: 'end_turn' };
      break;
    }
    case 'session/close':
      loaded.delete(sid);
      break;
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: 'Unsupported' } });
      continue;
  }
  send({ id, result });
}
