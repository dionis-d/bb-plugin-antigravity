import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const sessionId = 'synthetic-weather-session';
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
let server;

async function checkWeather() {
  const mcp = spawn(server.command, server.args, {
    env: { ...process.env, ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false, `MCP server closed during ${method}`);
      const response = JSON.parse(value);
      if (response.id === id) {
        assert.ok(response.result, value);
        return response.result;
      }
    }
  }
  try {
    await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const { tools } = await request('tools/list', {});
    assert.deepEqual(tools.map(tool => tool.name), ['visible_tool', 'bb_search_tools', 'bb_call_tool']);
    const found = await request('tools/call', { name: 'bb_search_tools', arguments: { query: 'weather' } });
    assert.equal(JSON.parse(found.content[0].text).tools[0].name, 'weather_probe');
    const wrapper = process.env.FAKE_AGY_MCP_WRAPPER;
    const toolArgs = { city: 'Sample City' };
    if (wrapper === 'generic' || wrapper === 'object') {
      toolArgs.details = ['Preview data:image/png;base64,c3ludGhldGlj', 'x'.repeat(70 * 1024)];
    }
    const args = { name: 'weather_probe', ...wrapper === 'omitted' ? {} : {
      arguments: wrapper === 'encoded' ? JSON.stringify(toolArgs) : toolArgs,
    } };
    const update = wrapper !== 'generic'
      ? { toolCallId: 'weather', title: 'MCP Tool bb_call_tool', kind: 'execute',
          rawInput: { ServerName: 'bb-bridge', ToolName: 'bb_call_tool', Arguments: args } }
      : { toolCallId: 'weather', title: 'Run mcp_bb-bridge_bb_call_tool', kind: 'other', rawInput: args };
    send({ method: 'session/update', params: { sessionId, update: { ...update, sessionUpdate: 'tool_call', status: 'pending' } } });
    const called = await request('tools/call', { name: 'bb_call_tool', arguments: args });
    assert.equal(called.isError ?? false, false, JSON.stringify(called));
    send({ method: 'session/update', params: { sessionId, update: {
      ...update, sessionUpdate: 'tool_call_update', status: 'completed',
    } } });
    return called.content[0].text;
  } finally {
    mcp.stdin.end();
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  let result = {};
  if (method === 'initialize') {
    result = { protocolVersion: 1, agentCapabilities: {
      _meta: { antigravity: { systemPrompt: { append: true } } },
    } };
  }
  if (method === 'session/new') {
    server = params.mcpServers.find(candidate => candidate.name === 'bb-bridge');
    result = { sessionId };
  }
  if (method === 'session/prompt') {
    const text = await checkWeather().catch(error => String(error.stack ?? error));
    send({ method: 'session/update', params: { sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    } } });
    result = { stopReason: 'end_turn' };
  }
  if (id !== undefined) send({ id, result });
}
