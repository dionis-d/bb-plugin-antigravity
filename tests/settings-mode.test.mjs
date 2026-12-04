import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../server.ts';
import { mapPromptMode } from '../prompt-mode.ts';

test('enable setting adds and removes the provider without reload', async () => {
  let change;
  let registered = 0;
  let disposed = 0;
  await plugin({
    settings: { define(descriptors) {
      assert.equal(descriptors.enabled.default, true);
      return { get: async () => ({ enabled: false }), onChange(fn) { change = fn; } };
    } },
    providers: { register() { registered++; return { dispose() { disposed++; } }; } },
  });
  assert.equal(registered, 0);
  change({ enabled: true });
  assert.equal(registered, 1);
  change({ enabled: false });
  assert.equal(disposed, 1);
});

test('provider and usage settings apply independently at startup and on change', async () => {
  const combinations = [
    { enabled: false, usageEnabled: false },
    { enabled: false, usageEnabled: true },
    { enabled: true, usageEnabled: true },
    { enabled: true, usageEnabled: false },
  ];
  for (const initial of combinations) {
    let change;
    let listResources;
    let provider;
    let registrations = 0;
    let invalidations = 0;
    await plugin({
      settings: { define() {
        return { get: async () => initial, onChange(fn) { change = fn; } };
      } },
      providers: { register(value) {
        assert.equal(provider, undefined);
        provider = value;
        registrations++;
        return { dispose() { provider = undefined; } };
      } },
      rpc: {
        register(_, handlers) { listResources = handlers['provider-usage.v1.listResources']; },
        experimental_invalidateAll() { invalidations++; },
      },
      sdk: {
        hosts: { list: async () => [{ id: 'host', name: 'Machine', status: 'connected' }] },
        providers: { list: async () => provider ? [{ ...provider, pluginId: 'antigravity-cli' }] : [] },
      },
    });
    async function assertMode({ enabled, usageEnabled }) {
      assert.equal(Boolean(provider), enabled);
      assert.equal(provider?.maintenance.usage, enabled ? usageEnabled : undefined);
      assert.equal((await listResources({})).resources.length, Number(usageEnabled));
    }
    await assertMode(initial);
    let previous = initial;
    for (const next of [...combinations, combinations.at(-1)]) {
      const usageChanged = next.usageEnabled !== previous.usageEnabled;
      const providerChanged = next.enabled !== previous.enabled;
      const expectedRegistrations = registrations + Number(next.enabled && (providerChanged || usageChanged));
      const expectedInvalidations = invalidations + Number(usageChanged || (next.usageEnabled && providerChanged));
      change(next);
      await assertMode(next);
      assert.equal(registrations, expectedRegistrations);
      assert.equal(invalidations, expectedInvalidations);
      previous = next;
    }
  }
});

test('Plan and Build override stale native modes and preserve other options', () => {
  for (const permissionMode of ['accept-edits', 'full']) {
    for (const promptMode of ['plan', undefined]) {
      const line = JSON.stringify({ method: 'turn/start', params: { options: {
        permissionMode, promptMode, sessionOptions: { mode: 'default', other: 'keep' },
      } } });
      const options = JSON.parse(mapPromptMode(line)).params.options;
      assert.equal(options.sessionOptions.mode, promptMode === 'plan' ? 'plan' : 'accept-edits');
      assert.equal(options.sessionOptions.other, 'keep');
      assert.equal(options.permissionMode, permissionMode);
    }
  }
  for (const line of ['invalid', 'null', '{"method":"initialize"}']) assert.equal(mapPromptMode(line), line);
});


test('native work-mode selection is honored independently of permissions', () => {
  for (const permissionMode of ['accept-edits', 'full']) {
    for (const mode of ['plan', 'accept-edits', 'default', undefined]) {
      const options = JSON.parse(mapPromptMode(JSON.stringify({method: 'turn/start', params: {options: {permissionMode, sessionOptions: {mode}}}}))).params.options;
      assert.equal(options.sessionOptions.mode, mode === 'plan' ? 'plan' : 'accept-edits');
      assert.equal(options.permissionMode, permissionMode);
    }
  }
});
