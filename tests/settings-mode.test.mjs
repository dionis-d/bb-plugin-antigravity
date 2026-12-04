import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import plugin from '../server.ts';
import { mapPromptMode } from '../prompt-mode.ts';

async function startPlugin(initial, api = {}, setSettings) {
  let change;
  await plugin(Object.defineProperties({
    settings: { define() {
      return {
        get: async () => initial,
        experimental_set: setSettings && (async values => {
          await setSettings(values);
          change?.({ ...initial, ...values });
        }),
        onChange(fn) { change = fn; },
      };
    } },
    providers: { register() { return { dispose() {} }; } },
  }, Object.getOwnPropertyDescriptors(api)));
  return change;
}

function pluginStorage() {
  const values = new Map();
  return { values, kv: {
    get: async key => values.get(key),
    set: async (key, value) => values.set(key, value),
    delete: async key => values.delete(key),
  } };
}

function builtinProvider(t, initiallyEnabled = true) {
  const entry = { id: 'acp-antigravity', enabled: initiallyEnabled };
  return {
    catalog: t.mock.fn(async () => [{ ...entry }]),
    setEnabled: t.mock.fn(async ({ providerId, enabled }) => {
      assert.equal(providerId, entry.id);
      entry.enabled = enabled;
    }),
  };
}

test('rapid provider mode changes reconcile in order and restore only plugin-owned disables', async t => {
  const providers = builtinProvider(t);
  const calls = () => providers.setEnabled.mock.calls.map(call => call.arguments[0].enabled);
  const startup = Promise.withResolvers();
  const catalog = providers.catalog;
  providers.catalog = t.mock.fn(async () => {
    if (providers.catalog.mock.callCount() === 0) await startup.promise;
    return catalog();
  });
  const change = await startPlugin({ providerMode: 'plugin' }, { sdk: { providers } });
  for (const providerMode of ['builtin', 'both', 'plugin', 'both']) change({ providerMode });
  await setImmediate();
  assert.equal(providers.catalog.mock.callCount(), 1);
  assert.deepEqual(calls(), []);
  startup.resolve();
  await setImmediate();
  assert.deepEqual(calls(), [false, true, false, true]);
  assert.equal(catalog.mock.callCount(), 4);
});

test('both mode restores the built-in provider across reloads only when the plugin disabled it', async t => {
  const storage = pluginStorage();
  const { values } = storage;
  const providers = builtinProvider(t, false);
  const api = { sdk: { providers }, storage };
  const change = await startPlugin({ providerMode: 'plugin' }, api);
  change({ providerMode: 'both' });
  await setImmediate();
  assert.equal(providers.setEnabled.mock.callCount(), 0);
  assert.equal(values.size, 0);

  change({ providerMode: 'builtin' });
  change({ providerMode: 'plugin' });
  await setImmediate();
  assert.equal(values.get('disabledBuiltinAntigravity'), true);

  await startPlugin({ providerMode: 'both' }, api);
  await setImmediate();
  assert.deepEqual(providers.setEnabled.mock.calls.map(call => call.arguments[0]), [
    { providerId: 'acp-antigravity', enabled: true },
    { providerId: 'acp-antigravity', enabled: false },
    { providerId: 'acp-antigravity', enabled: true },
  ]);
  assert.equal(values.size, 0);
});

test('migrates the legacy toggle once before registering or reconciling providers', async t => {
  for (const enabled of [false, true]) {
    const storage = pluginStorage();
    const providers = builtinProvider(t);
    const register = t.mock.fn(() => ({ dispose() {} }));
    const setSettings = t.mock.fn(async () => {
      assert.equal(register.mock.callCount(), 0);
      assert.equal(providers.catalog.mock.callCount(), 0);
    });
    const initial = { providerMode: 'plugin', enabled };
    const api = { storage, sdk: { providers }, providers: { register } };
    await startPlugin(initial, api, setSettings);
    await setImmediate();
    assert.deepEqual(setSettings.mock.calls.map(call => call.arguments[0]),
      [enabled ? { enabled: null } : { providerMode: 'builtin', enabled: null }]);
    assert.equal(storage.values.get('migratedLegacyEnabled'), true);
    assert.equal(register.mock.callCount(), Number(enabled));
    assert.equal(providers.catalog.mock.callCount(), 1);
    assert.equal(providers.setEnabled.mock.callCount(), Number(enabled));

    await startPlugin({ providerMode: 'both', enabled }, api, setSettings);
    await setImmediate();
    assert.equal(setSettings.mock.callCount(), 1);
    assert.equal(register.mock.callCount(), 1 + Number(enabled));
  }
});

test('preserves the legacy built-in choice for startup if saving the migration fails', async t => {
  const storage = pluginStorage();
  const providers = builtinProvider(t);
  const register = t.mock.fn();
  const warn = t.mock.fn();
  const initial = { providerMode: 'plugin', enabled: false };
  const api = { storage, sdk: { providers }, providers: { register }, log: { warn } };
  const change = await startPlugin(initial, api, async () => { throw new Error('settings write failed'); });
  change({ ...initial, sandbox: true });
  await setImmediate();
  assert.equal(register.mock.callCount(), 0);
  assert.equal(providers.setEnabled.mock.callCount(), 0);
  assert.equal(providers.catalog.mock.callCount(), 1);
  assert.equal(storage.values.has('migratedLegacyEnabled'), false);
  assert.equal(warn.mock.callCount(), 1);
});

test('records ownership before disabling BB’s built-in provider and rolls back on failure', async t => {
  const key = 'disabledBuiltinAntigravity';
  for (const failStorage of [true, false]) {
    const storage = pluginStorage();
    const providers = builtinProvider(t);
    const warn = t.mock.fn();
    if (failStorage) {
      storage.kv.set = async () => { throw new Error('storage write failed'); };
    }
    providers.setEnabled = t.mock.fn(async () => {
      assert.equal(storage.values.get(key), true);
      throw new Error('provider change failed');
    });
    const change = await startPlugin({ providerMode: 'plugin' }, { storage, sdk: { providers }, log: { warn } });
    await setImmediate();
    assert.equal(providers.setEnabled.mock.callCount(), failStorage ? 0 : 1);
    assert.match(warn.mock.calls[0].arguments[0], failStorage ? /storage write failed/ : /provider change failed/);
    assert.equal(storage.values.has(key), false);
    change({ providerMode: 'both' });
    await setImmediate();
    assert.equal(providers.catalog.mock.callCount(), 1);
  }
});

test('changing an unrelated setting preserves a manual built-in provider change', async t => {
  const providers = builtinProvider(t);
  const change = await startPlugin({ providerMode: 'plugin' }, { sdk: { providers } });
  await setImmediate();
  await providers.setEnabled({ providerId: 'acp-antigravity', enabled: true });
  change({ providerMode: 'plugin', sandbox: true });
  await setImmediate();
  assert.equal(providers.catalog.mock.callCount(), 1);
  assert.equal(providers.setEnabled.mock.callCount(), 2);
});

test('settings work when the SDK or built-in provider is absent or the SDK getter throws', async t => {
  const providers = {
    catalog: t.mock.fn(async () => []),
    setEnabled: t.mock.fn(),
  };
  const warn = t.mock.fn();
  const apis = [{}, { sdk: { providers } }, {
    get sdk() { throw new Error('SDK not bound'); },
    log: { warn },
  }];
  for (const api of apis) {
    let active = 0;
    api.providers = { register() { active++; return { dispose() { active--; } }; } };
    const change = await startPlugin({ providerMode: 'unknown' }, api);
    assert.equal(active, 1);
    change({ providerMode: 'builtin' });
    assert.equal(active, 0);
    change({ providerMode: 'both' });
    assert.equal(active, 1);
  }
  await setImmediate();
  assert.equal(providers.catalog.mock.callCount(), 2);
  assert.equal(providers.setEnabled.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), 3);
  assert.match(warn.mock.calls[0].arguments[0], /SDK not bound/);
});

test('provider and usage settings apply independently at startup and on change', async () => {
  const combinations = [
    { providerMode: 'plugin', usageEnabled: true },
    { providerMode: 'builtin', usageEnabled: true },
    { providerMode: 'both', usageEnabled: true },
    { providerMode: 'plugin', usageEnabled: false },
    { providerMode: 'builtin', usageEnabled: false },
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
        providers: { list: async () => provider ? [{ ...provider, pluginId: 'antigravity-cli' }] : [{
          id: 'acp-antigravity', displayName: 'Antigravity', maintenance: { usage: false },
        }] },
      },
    });
    async function assertMode({ providerMode, usageEnabled }) {
      const enabled = providerMode !== 'builtin';
      assert.equal(Boolean(provider), enabled);
      assert.equal(provider?.maintenance.usage, enabled ? usageEnabled : undefined);
      const { resources } = await listResources({});
      assert.deepEqual(resources.map(resource => resource.providerId),
        usageEnabled ? [enabled ? 'antigravity-cli' : 'acp-antigravity'] : []);
    }
    await assertMode(initial);
    let previous = initial;
    for (const next of [...combinations, combinations.at(-1)]) {
      const usageChanged = next.usageEnabled !== previous.usageEnabled;
      const enabled = next.providerMode !== 'builtin';
      const providerChanged = enabled !== (previous.providerMode !== 'builtin');
      const expectedRegistrations = registrations + Number(enabled && (providerChanged || usageChanged));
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
