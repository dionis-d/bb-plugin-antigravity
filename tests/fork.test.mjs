import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const fixture = name => fileURLToPath(new URL(name, import.meta.url));

async function startHost(t, supportsFork) {
  const dir = await mkdtemp(join(tmpdir(), 'bb-fork-host-'));
  const capabilityFile = join(dir, 'supports-fork');
  const install = supported => writeFile(capabilityFile, String(supported));
  await install(supportsFork);
  const worker = spawn(process.execPath, ['--experimental-strip-types', fixture('./health-bridge-fixture.mjs'), '--interactive'], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  const closed = new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('close', resolve);
  });
  t.after(async () => {
    worker.stdin.end();
    assert.equal(await closed, 0);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const lines = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    worker.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'bridge exited before replying');
      const message = JSON.parse(value);
      if (message.id === id) return message;
    }
  }
  const init = await request('initialize', { protocolVersion: 1, client: { name: 'test', version: '1' } });
  assert.equal(init.result.capabilities.fork, 'tip');
  return {
    install,
    fork: () => request('thread/fork', {
      threadId: 'child-' + id, sourceProviderThreadId: 'fake-session', cwd: dir, instructionMode: 'append',
      options: {
        permissionMode: 'accept-edits', permissionScope: 'workspace', approvalReviewer: 'user', permissionEscalation: 'deny',
        providerOptions: { acpLaunchSpec: {
          displayName: 'Test agent', command: process.execPath, args: [fixture('./fake-acp.mjs')],
          env: { FAKE_FORK_FILE: capabilityFile },
        } },
      },
    }),
  };
}

test('tip forks follow each host CLI across an upgrade and a downgrade', { timeout: 30000 }, async t => {
  const [oldHost, newHost] = await Promise.all([startHost(t, false), startHost(t, true)]);
  async function check(unsupported, supported) {
    const [failure, success] = await Promise.all([unsupported.fork(), supported.fork()]);
    assert.match(failure.error?.message ?? '', /does not advertise session\/fork support/i);
    assert.equal(success.result?.providerThreadId, 'fake-fork-session', JSON.stringify(success));
  }
  await check(oldHost, newHost);
  await Promise.all([oldHost.install(true), newHost.install(false)]);
  await check(newHost, oldHost);
});
