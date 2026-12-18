import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { withAntigravityExtensions } from '../acp-bridge.ts';

test('BB owns lifecycle and standard methods, and only sessions get the extended dialect', () => {
  const calls = [];
  const base = {
    experimental_apiVersion: 1,
    start: context => calls.push(context),
    handleLine: line => calls.push(JSON.parse(line)),
    onClose: () => calls.push('closed'),
  };
  let starts = 0;
  const bridge = withAntigravityExtensions(base, {
    start() { starts++; },
    usage() { assert.fail('unexpected quota request'); },
    session(request, forward) { forward(JSON.stringify({ ...request, extended: true })); },
  });
  bridge.start('started');
  assert.equal(calls.shift(), 'started');
  for (const method of ['model/list', 'provider/health', 'provider/installation/status', 'provider/installation/run']) {
    const params = { providerOptions: { acpDialect: 'antigravity-cli' } };
    bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
    assert.deepEqual(calls.shift(), { jsonrpc: '2.0', id: 1, method, params: { providerOptions: { acpDialect: 'antigravity' } } });
  }
  for (const method of ['thread/start', 'thread/resume', 'thread/fork', 'turn/start', 'turn/steer']) {
    const params = { options: { providerOptions: { acpDialect: 'antigravity' } } };
    bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }));
    const call = calls.shift();
    assert.equal(call.extended, true);
    assert.equal(call.params.options.providerOptions.acpDialect, 'antigravity-cli');
  }
  const unknown = { jsonrpc: '2.0', id: 3, method: 'future/method', params: { providerOptions: { feature: true } } };
  bridge.handleLine(JSON.stringify(unknown));
  assert.deepEqual(calls.shift(), unknown);
  bridge.onClose();
  assert.equal(starts, 1);
  assert.deepEqual(calls, ['closed']);
});

function quotaRequest(t, data) {
  const cwd = mkdtempSync(join(tmpdir(), 'bb-native-usage-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // The real SDK invokes "<command> usage --json". Node runs our inert fixture.
  writeFileSync(join(cwd, 'usage'), `
    require('node:fs').appendFileSync('calls', '1');
    console.log(JSON.stringify(${JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data } })}));
  `);
  const request = { jsonrpc: '2.0', id: 42, method: 'provider/usage', params: {
    providerId: 'antigravity-cli', providerOptions: {
      acpDialect: 'antigravity-cli',
      acpLaunchSpec: { displayName: 'Fixture', command: process.execPath, args: [], env: {} },
    },
  } };
  const fixture = fileURLToPath(new URL('./health-bridge-fixture.mjs', import.meta.url));
  const run = spawnSync(process.execPath, ['--experimental-strip-types', fixture], {
    cwd, input: JSON.stringify(request) + '\n', encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const response = JSON.parse(run.stdout);
  assert.equal(response.id, 42);
  assert.equal(response.result?.usage?.status, 'ok', run.stdout);
  return { windows: response.result.usage.windows, calls: readFileSync(join(cwd, 'calls'), 'utf8') };
}

test('native quota keeps BB precision and model metadata, skips disabled windows and runs once', t => {
  const { windows, calls } = quotaRequest(t, { groups: [{ name: 'Gemini Models', buckets: [
    { name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.8543 },
    { name: 'Unused', window: '5h', disabled: true, remaining_fraction: 0.5 },
    { name: 'Credits', remaining_amount: 4 },
  ] }] });
  assert.equal(calls, '1');
  assert.equal(windows.length, 1);
  assert.equal(windows[0].label, 'Gemini 7d');
  assert.equal(windows[0].model, 'Gemini');
  assert.equal(windows[0].kind, 'weekly');
  assert.equal(windows[0].usedPercent, 14.57);
});

test('a CLI with ungrouped quota uses the plugin fallback and emits one reply', t => {
  const { windows, calls } = quotaRequest(t, { buckets: [
    { name: 'Daily Limit', remaining_fraction: 0 },
    { name: 'Unknown' },
  ] });
  assert.equal(calls, '11');
  assert.equal(windows.length, 1);
  assert.equal(windows[0].usedPercent, 100);
});
