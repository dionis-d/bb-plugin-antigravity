import test from 'node:test';
import assert from 'node:assert/strict';
import {
  antigravityUsageHostContract,
  formatBucketWindowLabel,
  normalizeAntigravityUsageOutput,
  readAntigravityProviderUsage,
  registerAntigravityUsageSource,
} from '../usage.ts';
import { experimental_providerBridge } from './isolated-host.mjs';
import { providerUsageResultSchema } from '@get-bb/plugin-sdk/provider-bridge';

const SAMPLE_USAGE_JSON = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: '',
  command: {
    name: 'usage',
    data: {
      description: 'Within each group, models share a weekly limit and a 5-hour limit.',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini Flash, Gemini Pro',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.9584503769874573,
              reset_time: '2026-11-11T18:50:51Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.9029293060302734,
              reset_time: '2026-11-05T15:30:15Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus, Claude Sonnet, GPT-OSS',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.16722920536994934,
              reset_time: '2026-11-11T22:11:24Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.4976448118686676,
              reset_time: '2026-11-05T16:20:13Z',
            },
          ],
        },
        {
          name: 'Gemini 4 Argon',
          description: 'For paid Pro plans, Argon quota is separate.',
          buckets: [
            {
              id: 'gemini-argon-wtu-weekly',
              name: 'Gemini 4 Argon Weekly Limit',
              window: 'weekly',
              remaining_fraction: 0.6540166735649109,
              reset_time: '2026-11-11T20:39:54Z',
            },
          ],
        },
      ],
    },
  },
});

test('normalizes Antigravity per-model quota groups into BB usage windows', () => {
  const result = normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON);
  const parsed = providerUsageResultSchema.parse(result);
  assert.equal(parsed.supported, true);
  assert.equal(parsed.usage.status, 'ok');
  assert.deepEqual(parsed.usage.windows, [
    {
      label: 'Gemini 7d',
      usedPercent: 4,
      resetsAt: '2026-11-11T18:50:51.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Gemini 5h',
      usedPercent: 10,
      resetsAt: '2026-11-05T15:30:15.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Claude/GPT 7d',
      usedPercent: 83,
      resetsAt: '2026-11-11T22:11:24.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Claude/GPT 5h',
      usedPercent: 50,
      resetsAt: '2026-11-05T16:20:13.000Z',
      kind: 'custom',
      model: null,
    },
    {
      label: 'Argon 7d',
      usedPercent: 35,
      resetsAt: '2026-11-11T20:39:54.000Z',
      kind: 'custom',
      model: null,
    },
  ]);
});

test('keeps unused quota windows with zero reset timestamps', () => {
  const result = normalizeAntigravityUsageOutput(JSON.stringify({
    command: {
      name: 'usage',
      data: {
        groups: [{
          name: 'Claude and GPT models',
          buckets: [
            { name: 'Weekly limit', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            { name: 'Five hour limit', remaining_fraction: 1, reset_time: '0001-01-01T00:00:00Z' },
          ],
        }],
      },
    },
  }));
  assert.equal(result.usage.status, 'ok');
  assert.deepEqual(
    result.usage.windows.map(({ label, usedPercent, resetsAt }) => ({ label, usedPercent, resetsAt })),
    [
      { label: 'Claude/GPT 7d', usedPercent: 0, resetsAt: null },
      { label: 'Claude/GPT 5h', usedPercent: 0, resetsAt: null },
    ],
  );
});

test('formats bucket window labels concisely', () => {
  assert.equal(formatBucketWindowLabel('Gemini Models', { name: 'Weekly Limit Remaining', window: 'weekly' }), 'Gemini 7d');
  assert.equal(formatBucketWindowLabel('Claude and GPT models', { name: 'Five Hour Limit Remaining', window: '5h' }), 'Claude/GPT 5h');
  assert.equal(formatBucketWindowLabel('Gemini 4 Argon', { name: 'Gemini 4 Argon Weekly Limit', window: 'weekly' }), 'Argon 7d');
  assert.equal(formatBucketWindowLabel(null, { name: 'Daily Limit', window: 'daily' }), '1d');
});

test('skips disabled buckets and treats omitted remaining_fraction on active buckets as 100% used', () => {
  const json = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                reset_time: '2026-11-11T22:11:24Z',
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                disabled: true,
                remaining_fraction: 0.14,
              },
            ],
          },
        ],
      },
    },
  });
  const result = normalizeAntigravityUsageOutput(json);
  assert.equal(result.usage.status, 'ok');
  assert.deepEqual(result.usage.windows, [
    {
      label: 'Claude/GPT 7d',
      usedPercent: 100,
      resetsAt: '2026-11-11T22:11:24.000Z',
      kind: 'custom',
      model: null,
    },
  ]);
});

test('collects model quota and reset times with the structured usage command', async () => {
  const result = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async (_, args) => ({
      stdout: args.join(' ') === 'usage --json' ? SAMPLE_USAGE_JSON : '',
      stderr: '',
    }),
  });
  assert.equal(result.usage.status, 'ok');
  assert.deepEqual(
    result.usage.windows.map(({ label, usedPercent, resetsAt }) => [label, usedPercent, resetsAt]),
    [
      ['Gemini 7d', 4, '2026-11-11T18:50:51.000Z'],
      ['Gemini 5h', 10, '2026-11-05T15:30:15.000Z'],
      ['Claude/GPT 7d', 83, '2026-11-11T22:11:24.000Z'],
      ['Claude/GPT 5h', 50, '2026-11-05T16:20:13.000Z'],
      ['Argon 7d', 35, '2026-11-11T20:39:54.000Z'],
    ],
  );
});

test('shows exhausted structured quota and omits windows with missing fractions', async () => {
  const result = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async () => ({
      stdout: JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [{
              name: 'Gemini Models',
              buckets: [
                { name: 'Weekly Limit', remaining_fraction: 0 },
                { name: 'Five Hour Limit' },
                { name: 'Daily Limit', remaining_amount: 10 },
              ],
            }],
          },
        },
      }),
      stderr: '',
    }),
  });
  assert.equal(result.usage.status, 'ok');
  assert.deepEqual(result.usage.windows.map(({ label, usedPercent }) => [label, usedPercent]), [
    ['Gemini 7d', 100],
  ]);
});

test('collects quota with the slash command when an older CLI rejects usage', async () => {
  const result = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async (_, args) => {
      if (args.join(' ') === 'usage --json') {
        throw Object.assign(new Error('exit 2'), { stderr: 'Error: unexpected argument "usage".\n' });
      }
      return {
        stdout: args.join(' ') === '-p /usage --output-format json' ? SAMPLE_USAGE_JSON : '',
        stderr: '',
      };
    },
  });
  assert.equal(result.usage.status, 'ok');
  assert.equal(result.usage.windows[0].label, 'Gemini 7d');
});

test('reports sign-in required when the structured usage command fails', async () => {
  const result = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async (_, args) => {
      if (args.join(' ') !== 'usage --json') return { stdout: SAMPLE_USAGE_JSON, stderr: '' };
      throw Object.assign(new Error('exit 1'), {
        stderr: 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.',
      });
    },
  });
  assert.deepEqual(result, { supported: true, usage: { status: 'unauthenticated' } });
});

test('handles missing executable, unauthenticated, expired, and malformed usage responses', async () => {
  const notInstalled = await readAntigravityProviderUsage({
    resolveCommand: () => null,
  });
  assert.deepEqual(notInstalled, { supported: true, usage: { status: 'not_installed' } });

  const unauth = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async () => {
      throw Object.assign(new Error('You are currently not signed in.'), { stdout: '', stderr: '' });
    },
  });
  assert.deepEqual(unauth, { supported: true, usage: { status: 'unauthenticated' } });

  const expired = await readAntigravityProviderUsage({
    resolveCommand: () => '/usr/bin/agy',
    execFile: async () => {
      throw Object.assign(new Error('OAuth session expired: invalid_grant'), { stdout: '', stderr: '' });
    },
  });
  assert.deepEqual(expired, { supported: true, usage: { status: 'expired' } });

  const malformed = normalizeAntigravityUsageOutput('not json');
  assert.equal(malformed.supported, true);
  assert.equal(malformed.usage.status, 'error');
});

test('reports location eligibility failures without including CLI diagnostics', async () => {
  const stderr = 'Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.';
  for (const exitWithError of [true, false]) {
    const result = await readAntigravityProviderUsage({
      resolveCommand: () => '/usr/bin/agy',
      execFile: async () => {
        if (exitWithError) throw Object.assign(new Error('exit 1'), { stderr });
        return { stdout: '', stderr };
      },
    });
    assert.equal(result.usage.status, 'error');
    assert.equal(result.usage.message, 'Antigravity CLI cannot report usage for this account in its current location. See the supported locations in the Google Antigravity FAQ.');
  }
});

test('recognizes authentication failures in usage output', () => {
  assert.equal(normalizeAntigravityUsageOutput('Not signed in').usage.status, 'unauthenticated');
  assert.equal(normalizeAntigravityUsageOutput(JSON.stringify({ status: 'ERROR', error: 'token expired' })).usage.status, 'expired');
});

test('returns error when command resolution throws', async () => {
  const result = await readAntigravityProviderUsage({
    resolveCommand: () => { throw new Error('resolution failed'); },
  });
  assert.equal(result.usage.status, 'error');
});

test('responds to provider/usage JSON-RPC requests', async () => {
  const originalWrite = process.stdout.write;
  try {
    experimental_providerBridge.start();
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No usage response')), 5000);
      process.stdout.write = chunk => {
        clearTimeout(timer);
        resolve(String(chunk));
        return true;
      };
      experimental_providerBridge.handleLine(JSON.stringify({
        jsonrpc: '2.0', id: 42, method: 'provider/usage',
        params: { providerOptions: { acpLaunchSpec: { displayName: 'Missing', command: 'missing-antigravity-test-command', args: [], env: {} } } },
      }));
    });
    const parsed = JSON.parse(await response);
    assert.equal(parsed.jsonrpc, '2.0');
    assert.equal(parsed.id, 42);
    assert.deepEqual(providerUsageResultSchema.parse(parsed.result), { supported: true, usage: { status: 'not_installed' } });
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('registers discoverable provider-usage.v1 RPC handlers and returns host usage', async () => {
  let registeredContract;
  let registeredHandlers;
  let registeredOptions;

  const mockBb = {
    pluginId: 'antigravity-cli',
    rpc: {
      register(contract, handlers, options) {
        registeredContract = contract;
        registeredHandlers = handlers;
        registeredOptions = options;
      },
    },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: 'connected' }],
        get: async ({ hostId }) => ({ id: hostId, name: 'Primary Machine', status: 'connected' }),
      },
      providers: {
        list: async () => [
          {
            id: 'antigravity-cli',
            pluginId: 'antigravity-cli',
            displayName: 'Antigravity CLI',
          },
        ],
      },
      system: {
        usageLimits: async () => ({
          'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage,
        }),
      },
    },
  };

  registerAntigravityUsageSource(mockBb);
  assert.ok(registeredContract);
  assert.equal(registeredOptions?.experimental_discoverable, true);

  const listResult = await registeredHandlers['provider-usage.v1.listResources']({});
  assert.equal(listResult.resources.length, 1);
  assert.equal(listResult.resources[0].providerId, 'antigravity-cli');
  assert.equal(listResult.resources[0].scope.kind, 'host');

  const getResult = await registeredHandlers['provider-usage.v1.getResource']({
    resourceId: listResult.resources[0].id,
    refresh: true,
  });
  assert.equal(getResult.usage.status, 'ok');
  assert.equal(getResult.usage.windows.length, 5);
  assert.equal(getResult.usage.windows[0].label, 'Gemini 7d');
});

test('usage-only mode attaches cached host RPC usage to the built-in provider', async t => {
  const connected = { id: 'host_1', name: 'Primary Machine', status: 'connected' };
  const disconnected = { id: 'host_2', name: 'Offline Machine', status: 'disconnected' };
  let hosts = [connected, disconnected];
  let currentHost = connected;
  let handlers;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let response = normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON);
  const call = t.mock.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const listProviders = t.mock.fn(async () => [{
    id: 'acp-antigravity',
    pluginId: 'provider-acp',
    displayName: 'Antigravity',
    maintenance: { usage: false },
  }]);
  registerAntigravityUsageSource({
    rpc: { register(_, registered) { handlers = registered; } },
    hosts: { experimental_client({ contract }) {
      assert.equal(contract, antigravityUsageHostContract);
      return { call };
    } },
    sdk: {
      hosts: {
        list: async () => hosts,
        get: async () => {
          if (!currentHost) throw { status: 404 };
          return currentHost;
        },
      },
      providers: { list: listProviders },
    },
  }, { providerEnabled: false });
  const list = () => handlers['provider-usage.v1.listResources']({});
  const get = (refresh = false) => handlers['provider-usage.v1.getResource']({ resourceId, refresh });

  assert.equal(call.mock.callCount(), 0);
  const { resources } = await list();
  assert.deepEqual(resources.map(resource => resource.scope.hostId), [connected.id]);
  const [{ id: resourceId, label, providerId }] = resources;
  assert.equal(resourceId, JSON.stringify([connected.id, 'antigravity-cli']));
  assert.equal(providerId, 'acp-antigravity');
  assert.equal(label, 'Antigravity');
  assert.deepEqual(listProviders.mock.calls.map(call => call.arguments), [[{ hostId: connected.id }]]);
  assert.equal(call.mock.callCount(), 0);
  const first = await get();
  assert.equal(first.usage.status, 'ok');
  assert.equal(first.usage.windows[0].label, 'Gemini 7d');
  assert.deepEqual(call.mock.calls[0].arguments, ['readUsage', {}, { hostId: connected.id }]);
  now += 59_999;
  assert.deepEqual(await get(), first);
  assert.equal(call.mock.callCount(), 1);
  now += 1;
  assert.equal((await get()).observedAt, now);
  assert.equal(call.mock.callCount(), 2);

  for (const usage of [
    { status: 'not_installed' },
    { status: 'unauthenticated' },
    { status: 'error', message: 'CLI failed' },
  ]) {
    response = { supported: true, usage };
    const result = await get(true);
    assert.deepEqual(result.usage, { ...usage, accountEmail: null, plan: null, planLabel: null });
  }
  response = new Error('host RPC failed');
  assert.equal((await get(true)).usage.message, 'Usage could not be collected from this machine.');
  currentHost = { ...connected, status: 'disconnected' };
  hosts = [currentHost, disconnected];
  assert.deepEqual((await list()).resources, resources);
  assert.equal((await get(true)).usage.message, 'Machine is disconnected.');
  currentHost = undefined;
  await assert.rejects(get(), /Usage resource no longer exists/);
  assert.deepEqual((await list()).resources, []);

  hosts = [connected];
  await list();
  hosts = [];
  await list();
  hosts = [{ ...connected, status: 'disconnected' }];
  assert.deepEqual((await list()).resources, []);
});

test('usage-only inventory preserves confirmed entries during lookup failures and removes duplicates', async t => {
  const host = { id: 'host_1', name: 'Machine', status: 'connected' };
  let currentHost = host;
  const lookupError = new Error('Inventory unavailable');
  let providers = lookupError;
  let handlers;
  const call = t.mock.fn(async () => normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON));
  registerAntigravityUsageSource({
    rpc: { register(_, registered) { handlers = registered; } },
    hosts: { experimental_client: () => ({ call }) },
    sdk: {
      hosts: { list: async () => [currentHost], get: async () => currentHost },
      providers: { async list() {
        if (providers instanceof Error) throw providers;
        return providers;
      } },
    },
  }, { providerEnabled: false });
  const list = () => handlers['provider-usage.v1.listResources']({});
  assert.deepEqual((await list()).resources, []);
  providers = [];
  const { resources } = await list();
  assert.equal(resources.length, 1);
  const [{ id: resourceId, providerId, label }] = resources;
  assert.equal(providerId, 'antigravity-cli');
  assert.equal(label, 'Antigravity CLI');
  const get = () => handlers['provider-usage.v1.getResource']({ resourceId, refresh: false });
  await get();

  providers = [{ id: 'acp-antigravity', displayName: '', maintenance: { usage: false } }];
  const native = { resources: [{ ...resources[0], providerId: 'acp-antigravity', label: 'Antigravity' }] };
  assert.deepEqual(await list(), native);
  providers = lookupError;
  assert.deepEqual(await list(), native);
  assert.equal((await get()).usage.message, 'Usage inventory could not be loaded from this machine.');
  assert.equal(call.mock.callCount(), 1);

  providers = [{ id: 'acp-antigravity', displayName: 'Antigravity', maintenance: { usage: true } }];
  assert.deepEqual((await list()).resources, []);
  providers = lookupError;
  assert.deepEqual((await list()).resources, []);
  currentHost = { ...host, status: 'disconnected' };
  assert.deepEqual((await list()).resources, []);
  assert.equal((await get()).observedAt, null);
  assert.equal(call.mock.callCount(), 1);
});

test('usage-only mode supplies and refreshes quota only on hosts without native usage', async t => {
  const current = { id: 'host_current', name: 'Current BB', status: 'connected' };
  const older = { id: 'host_older', name: 'Older BB', status: 'connected' };
  const hosts = [current, older];
  let handlers;
  const call = t.mock.fn(async () => normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON));
  registerAntigravityUsageSource({
    rpc: { register(_, registered) { handlers = registered; } },
    hosts: { experimental_client: () => ({ call }) },
    sdk: {
      hosts: { list: async () => hosts, get: async ({ hostId }) => hosts.find(host => host.id === hostId) },
      providers: { list: async ({ hostId }) => [{
        id: 'acp-antigravity',
        displayName: 'Antigravity',
        maintenance: hostId === current.id ? { usage: true } : undefined,
      }] },
    },
  }, { providerEnabled: false });

  const { resources } = await handlers['provider-usage.v1.listResources']({});
  assert.deepEqual(resources.map(({ providerId, scope }) => [providerId, scope.hostId]), [
    ['acp-antigravity', older.id],
  ]);
  const get = resourceId => handlers['provider-usage.v1.getResource']({ resourceId, refresh: true });
  await assert.rejects(get(JSON.stringify([current.id, 'antigravity-cli'])), /Usage resource no longer exists/);
  assert.equal((await get(resources[0].id)).usage.status, 'ok');
  assert.deepEqual(call.mock.calls.map(({ arguments: args }) => args), [['readUsage', {}, { hostId: older.id }]]);
});

test('direct usage-only reads evict the resource without calling host RPC when built-in usage starts', async t => {
  let host = { id: 'host_1', name: 'Machine', status: 'connected' };
  let nativeUsage = false;
  let handlers;
  const call = t.mock.fn(async () => normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON));
  registerAntigravityUsageSource({
    rpc: { register(_, registered) { handlers = registered; } },
    hosts: { experimental_client: () => ({ call }) },
    sdk: {
      hosts: { list: async () => [host], get: async () => host },
      providers: { list: async () => [{
        id: 'acp-antigravity',
        displayName: 'Antigravity',
        maintenance: { usage: nativeUsage },
      }] },
    },
  }, { providerEnabled: false });
  const get = refresh => handlers['provider-usage.v1.getResource']({
    resourceId: JSON.stringify([host.id, 'antigravity-cli']),
    refresh,
  });

  assert.equal((await get(false)).usage.status, 'ok');
  nativeUsage = true;
  await assert.rejects(get(false), /Usage resource no longer exists/);
  await assert.rejects(get(true), /Usage resource no longer exists/);
  assert.equal(call.mock.callCount(), 1);
  host = { ...host, status: 'disconnected' };
  assert.deepEqual((await handlers['provider-usage.v1.listResources']({})).resources, []);
  assert.equal((await get(false)).observedAt, null);
});

test('toggling the provider changes usage attribution without changing its resource ID or cached quota', async t => {
  const host = { id: 'host_1', name: 'Machine', status: 'connected' };
  let handlers;
  let pendingInventory;
  const call = t.mock.fn();
  const usageLimits = t.mock.fn(async () => ({
    'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage,
  }));
  const listProviders = t.mock.fn(async ({ capability }) => capability === 'usage'
    ? pendingInventory ?? [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }]
    : [{ id: 'acp-antigravity', pluginId: 'provider-acp', displayName: 'Antigravity', maintenance: { usage: false } }]);
  const controller = registerAntigravityUsageSource({
    rpc: { register(_, registered) { handlers = registered; } },
    hosts: { experimental_client: () => ({ call }) },
    sdk: {
      hosts: { list: async () => [host], get: async () => host },
      providers: { list: listProviders },
      system: { usageLimits },
    },
  });
  const list = () => handlers['provider-usage.v1.listResources']({});
  const { resources: [cli] } = await list();
  assert.equal(cli.providerId, 'antigravity-cli');
  assert.equal(cli.label, 'Antigravity CLI');
  const get = () => handlers['provider-usage.v1.getResource']({ resourceId: cli.id, refresh: false });
  const cached = await get();

  const inventoryGate = Promise.withResolvers();
  pendingInventory = inventoryGate.promise;
  const staleList = list();
  await Promise.resolve();
  assert.equal(listProviders.mock.callCount(), 3);
  controller.update({ providerEnabled: false });
  const native = { resources: [{ ...cli, providerId: 'acp-antigravity', label: 'Antigravity' }] };
  assert.deepEqual(await list(), native);
  inventoryGate.resolve([]);
  assert.deepEqual(await staleList, native);
  pendingInventory = undefined;
  assert.deepEqual(await get(), cached);
  assert.equal(call.mock.callCount(), 0);
  controller.update({ providerEnabled: true });
  assert.deepEqual(await list(), { resources: [cli] });
  assert.deepEqual(await get(), cached);
  assert.equal(usageLimits.mock.callCount(), 1);
});

for (const pendingStage of ['provider discovery', 'quota collection']) {
  test(`switches to host RPC when the provider is disabled during ${pendingStage}`, async t => {
    const host = { id: 'host_1', name: 'Machine', status: 'connected' };
    const provider = { id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' };
    const quota = normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON);
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const call = t.mock.fn(async () => quota);
    const usageLimits = t.mock.fn(async () => {
      assert.equal(pendingStage, 'quota collection');
      started.resolve();
      return gate.promise;
    });
    let handlers;
    const controller = registerAntigravityUsageSource({
      rpc: { register(_, registered) { handlers = registered; } },
      hosts: { experimental_client: () => ({ call }) },
      sdk: {
        hosts: { get: async () => host },
        providers: { list: async () => {
          if (pendingStage === 'quota collection') return [provider];
          started.resolve();
          return gate.promise;
        } },
        system: { usageLimits },
      },
    });
    const get = () => handlers['provider-usage.v1.getResource']({
      resourceId: JSON.stringify([host.id, provider.id]),
      refresh: false,
    });
    const pending = get();
    await started.promise;
    controller.update({ providerEnabled: false });
    assert.equal(call.mock.callCount(), 0);
    if (pendingStage === 'provider discovery') {
      gate.resolve([]);
      assert.equal((await pending).usage.status, 'ok');
      assert.equal(usageLimits.mock.callCount(), 0);
    } else {
      gate.reject(new Error('Provider is no longer registered.'));
      const failed = await pending;
      assert.equal(failed.usage.status, 'error');
      assert.equal(failed.usage.message, 'Usage could not be collected from this machine.');
      assert.equal(call.mock.callCount(), 0);
    }
    const recovered = await get();
    assert.equal(recovered.usage.status, 'ok');
    assert.equal(recovered.usage.windows[0].label, 'Gemini 7d');
    assert.deepEqual(call.mock.calls[0].arguments, ['readUsage', {}, { hostId: host.id }]);
    assert.deepEqual(await get(), recovered);
    assert.equal(call.mock.callCount(), 1);
  });
}

test('disabling usage clears observations and invalidates in-flight reads and inventory snapshots', async t => {
  const host = { id: 'host_1', name: 'Machine', status: 'connected' };
  const quota = normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON);
  let handlers;
  let pendingHosts;
  let pendingQuota;
  const invalidate = t.mock.fn();
  const call = t.mock.fn(async () => pendingQuota ?? quota);
  const controller = registerAntigravityUsageSource({
    rpc: {
      register(_, registered) { handlers = registered; },
      experimental_invalidateAll: invalidate,
    },
    hosts: { experimental_client: () => ({ call }) },
    sdk: {
      hosts: {
        list: async () => pendingHosts ?? [host],
        get: async () => host,
      },
    },
  }, { providerEnabled: false });
  const list = () => handlers['provider-usage.v1.listResources']({});
  const { resources: [{ id: resourceId }] } = await list();
  const get = (refresh = false) => handlers['provider-usage.v1.getResource']({ resourceId, refresh });
  await get();

  const quotaGate = Promise.withResolvers();
  pendingQuota = quotaGate.promise;
  const staleRead = get(true);
  const rejectedRead = assert.rejects(staleRead, /Usage resource no longer exists/);
  await Promise.resolve();
  assert.equal(call.mock.callCount(), 2);
  const hostGate = Promise.withResolvers();
  pendingHosts = hostGate.promise;
  const staleList = list();

  controller.update({ usageEnabled: false });
  assert.equal(invalidate.mock.callCount(), 1);
  assert.deepEqual(await list(), { resources: [] });
  await assert.rejects(get(), /Usage resource no longer exists/);
  controller.update({ usageEnabled: true });
  assert.equal(invalidate.mock.callCount(), 2);
  hostGate.resolve([host, { id: 'host_2', name: 'Other Machine', status: 'connected' }]);
  quotaGate.resolve(quota);
  assert.deepEqual(await staleList, { resources: [] });
  await rejectedRead;
  pendingHosts = [{ ...host, status: 'disconnected' }, { id: 'host_2', name: 'Other Machine', status: 'disconnected' }];
  assert.deepEqual(await list(), { resources: [] });
  assert.equal((await get()).usage.status, 'ok');
  assert.equal(call.mock.callCount(), 3);
});

test('evicts cached usage when the provider is removed', async () => {
  let handlers;
  let enabled = true;
  let collections = 0;
  const bb = {
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: { get: async () => ({ id: 'host_1', name: 'Machine', status: 'connected' }) },
      providers: { list: async () => enabled ? [{ id: 'antigravity-cli', pluginId: 'antigravity-cli' }] : [] },
      system: { usageLimits: async () => {
        collections++;
        return { 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage };
      } },
    },
  };
  registerAntigravityUsageSource(bb);
  const getResource = handlers['provider-usage.v1.getResource'];
  const resourceId = JSON.stringify(['host_1', 'antigravity-cli']);
  assert.equal((await getResource({ resourceId, refresh: true })).usage.status, 'ok');
  enabled = false;
  await assert.rejects(getResource({ resourceId, refresh: true }), /no longer exists/);
  enabled = true;
  await getResource({ resourceId, refresh: false });
  assert.equal(collections, 2);
});

test('does not invent a resource on first-ever failed host lookup, recovers on retry, and keeps remembered host visible', async () => {
  let handlers;
  let host2Failing = true;
  const collections = new Map();
  const hosts = [
    { id: 'host_1', name: 'Primary Machine', status: 'connected' },
    { id: 'host_2', name: 'Remote Machine', status: 'connected' },
  ];

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => hosts,
        get: async ({ hostId }) => hosts.find(h => h.id === hostId),
      },
      providers: {
        list: async ({ hostId }) => {
          if (hostId === 'host_2' && host2Failing) {
            throw new Error('Remote host lookup timed out');
          }
          return [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI (Remote)' }];
        },
      },
      system: {
        usageLimits: async ({ hostId }) => {
          collections.set(hostId, (collections.get(hostId) ?? 0) + 1);
          return { 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage };
        },
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host2Id = JSON.stringify(['host_2', 'antigravity-cli']);

  // Fresh host whose first-ever provider lookup fails must not invent a resource.
  const firstList = await listResources({});
  assert.equal(firstList.resources.length, 1);
  assert.equal(firstList.resources[0].scope.hostId, 'host_1');

  const healthyUsage = await getResource({ resourceId: firstList.resources[0].id, refresh: true });
  assert.equal(healthyUsage.usage.status, 'ok');
  assert.equal(healthyUsage.usage.windows.length, 5);

  // Direct getResource on an unconfirmed failing host reports error without remembering it.
  const failedUsage = await getResource({ resourceId: host2Id, refresh: true });
  assert.equal(failedUsage.usage.status, 'error');
  assert.equal(failedUsage.observedAt, null);
  const stillUnconfirmedList = await listResources({});
  assert.equal(stillUnconfirmedList.resources.length, 1);

  // Once the fresh host succeeds, it appears in inventory and is remembered.
  host2Failing = false;
  const recoveredList = await listResources({});
  assert.equal(recoveredList.resources.length, 2);
  assert.equal(recoveredList.resources[1].label, 'Antigravity CLI (Remote)');

  const recoveredUsage = await getResource({ resourceId: recoveredList.resources[1].id, refresh: true });
  assert.equal(recoveredUsage.usage.status, 'ok');
  assert.equal(recoveredUsage.usage.windows.length, 5);
  assert.equal(collections.get('host_1'), 1);
  assert.equal(collections.get('host_2'), 1);

  // Subsequent transient failure on the remembered host preserves its inventory entry and label.
  host2Failing = true;
  const rememberedList = await listResources({});
  assert.equal(rememberedList.resources.length, 2);
  assert.equal(rememberedList.resources[1].scope.hostId, 'host_2');
  assert.equal(rememberedList.resources[1].label, 'Antigravity CLI (Remote)');
});

test('preserves cached observations across transient host lookup failures and evicts only on confirmed removal', async () => {
  let handlers;
  let host2LookupFails = false;
  let host2GetError = null;
  let host2Enabled = true;
  let host2Present = true;
  const collections = new Map();
  const makeHosts = () => [
    { id: 'host_1', name: 'Primary Machine', status: 'connected' },
    ...(host2Present ? [{ id: 'host_2', name: 'Remote Machine', status: 'connected' }] : []),
  ];

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => makeHosts(),
        get: async ({ hostId }) => {
          if (hostId === 'host_2' && host2GetError) {
            throw host2GetError;
          }
          const found = makeHosts().find(h => h.id === hostId);
          if (!found) {
            throw Object.assign(new Error('Host not found'), { status: 404 });
          }
          return found;
        },
      },
      providers: {
        list: async ({ hostId }) => {
          if (hostId === 'host_2' && host2LookupFails) {
            throw new Error('Transient RPC failure');
          }
          if (hostId === 'host_2' && !host2Enabled) {
            return [];
          }
          return [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }];
        },
      },
      system: {
        usageLimits: async ({ hostId }) => {
          collections.set(hostId, (collections.get(hostId) ?? 0) + 1);
          return { 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage };
        },
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host1Id = JSON.stringify(['host_1', 'antigravity-cli']);
  const host2Id = JSON.stringify(['host_2', 'antigravity-cli']);

  await listResources({});
  const initialHost1 = await getResource({ resourceId: host1Id, refresh: true });
  const initialHost2 = await getResource({ resourceId: host2Id, refresh: true });
  assert.equal(initialHost1.usage.status, 'ok');
  assert.equal(initialHost2.usage.status, 'ok');
  assert.ok(initialHost2.observedAt !== null);

  // Transient inventory failure on host_2 keeps host_1 healthy and preserves host_2 cache.
  host2LookupFails = true;
  const listDuringFailure = await listResources({});
  assert.deepEqual(listDuringFailure.resources.map(r => r.id), [host1Id, host2Id]);
  const host1DuringFailure = await getResource({ resourceId: host1Id, refresh: false });
  assert.equal(host1DuringFailure.usage.status, 'ok');
  assert.equal(collections.get('host_1'), 1);

  const host2DuringFailure = await getResource({ resourceId: host2Id, refresh: true });
  assert.equal(host2DuringFailure.usage.status, 'error');
  assert.equal(host2DuringFailure.observedAt, initialHost2.observedAt);

  // Transient non-404 hosts.get error also preserves cached observation.
  host2LookupFails = false;
  host2GetError = Object.assign(new Error('Gateway unavailable'), { status: 503 });
  const host2TransientGetError = await getResource({ resourceId: host2Id, refresh: true });
  assert.equal(host2TransientGetError.usage.status, 'error');
  assert.equal(host2TransientGetError.observedAt, initialHost2.observedAt);

  // Recovery serves preserved cached observation when refresh is false.
  host2GetError = null;
  const host2RecoveredCached = await getResource({ resourceId: host2Id, refresh: false });
  assert.equal(host2RecoveredCached.usage.status, 'ok');
  assert.equal(host2RecoveredCached.observedAt, initialHost2.observedAt);
  assert.equal(collections.get('host_2'), 1);

  // Confirmed provider removal on host_2 evicts cache and drops host_2 from inventory.
  host2Enabled = false;
  const listAfterProviderRemoved = await listResources({});
  assert.deepEqual(listAfterProviderRemoved.resources.map(r => r.id), [host1Id]);
  await assert.rejects(getResource({ resourceId: host2Id, refresh: false }), /no longer exists/);

  // Re-enabling requires a fresh collection because confirmed removal evicted cache.
  host2Enabled = true;
  await listResources({});
  await getResource({ resourceId: host2Id, refresh: false });
  assert.equal(collections.get('host_2'), 2);

  // Confirmed host removal from hosts.list() also evicts cache.
  host2Present = false;
  const listAfterHostRemoved = await listResources({});
  assert.deepEqual(listAfterHostRemoved.resources.map(r => r.id), [host1Id]);
  await assert.rejects(getResource({ resourceId: host2Id, refresh: false }), /no longer exists/);
  host2Present = true;
  await listResources({});
  await getResource({ resourceId: host2Id, refresh: false });
  assert.equal(collections.get('host_2'), 3);
});

test('slow getResource does not overwrite a confirmed deletion', async () => {
  let handlers;
  let enabled = true;
  let releaseLimits;
  const limitsStarted = new Promise(resolve => {
    releaseLimits = resolve;
  });
  let finishLimits;
  const limitsGate = new Promise(resolve => {
    finishLimits = resolve;
  });

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: 'connected' }],
        get: async ({ hostId }) => ({ id: hostId, name: 'Primary Machine', status: 'connected' }),
      },
      providers: {
        list: async () => enabled ? [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }] : [],
      },
      system: {
        usageLimits: async () => {
          releaseLimits();
          await limitsGate;
          return { 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage };
        },
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host1Id = JSON.stringify(['host_1', 'antigravity-cli']);

  const slowGet = getResource({ resourceId: host1Id, refresh: true });
  await limitsStarted;

  enabled = false;
  const afterDelete = await listResources({});
  assert.deepEqual(afterDelete.resources, []);

  finishLimits();
  await assert.rejects(slowGet, /no longer exists/);

  await assert.rejects(getResource({ resourceId: host1Id, refresh: false }), /no longer exists/);
});

test('older inventory snapshot does not evict a newer confirmed resource', async () => {
  let handlers;
  let releaseSlowSnapshot;
  const slowSnapshotStarted = new Promise(resolve => {
    releaseSlowSnapshot = resolve;
  });
  let finishSlowSnapshot;
  const slowSnapshotGate = new Promise(resolve => {
    finishSlowSnapshot = resolve;
  });
  let host2Present = false;
  let hostsListCalls = 0;

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => {
          hostsListCalls++;
          if (hostsListCalls === 1) {
            releaseSlowSnapshot();
            await slowSnapshotGate;
            return [{ id: 'host_1', name: 'Primary Machine', status: 'connected' }];
          }
          return [
            { id: 'host_1', name: 'Primary Machine', status: 'connected' },
            ...(host2Present ? [{ id: 'host_2', name: 'Remote Machine', status: 'connected' }] : []),
          ];
        },
        get: async ({ hostId }) => ({
          id: hostId,
          name: hostId === 'host_1' ? 'Primary Machine' : 'Remote Machine',
          status: 'connected',
        }),
      },
      providers: {
        list: async () => [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }],
      },
      system: {
        usageLimits: async () => ({ 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage }),
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host2Id = JSON.stringify(['host_2', 'antigravity-cli']);

  const olderList = listResources({});
  await slowSnapshotStarted;

  host2Present = true;
  const newerList = await listResources({});
  assert.deepEqual(newerList.resources.map(r => r.scope.hostId), ['host_1', 'host_2']);
  const host2Usage = await getResource({ resourceId: host2Id, refresh: true });
  assert.equal(host2Usage.usage.status, 'ok');

  finishSlowSnapshot();
  await olderList;

  const afterOlderList = await listResources({});
  assert.deepEqual(afterOlderList.resources.map(r => r.scope.hostId), ['host_1', 'host_2']);
  const host2Cached = await getResource({ resourceId: host2Id, refresh: false });
  assert.equal(host2Cached.usage.status, 'ok');
  assert.equal(host2Cached.observedAt, host2Usage.observedAt);
});

test('disconnected host retains only its known resources without querying providers', async () => {
  let handlers;
  let host1Status = 'connected';
  let host2Status = 'disconnected';
  const providerListHosts = [];

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [
          { id: 'host_1', name: 'Primary Machine', status: host1Status },
          { id: 'host_2', name: 'Remote Machine', status: host2Status },
        ],
        get: async ({ hostId }) => ({
          id: hostId,
          name: hostId === 'host_1' ? 'Primary Machine' : 'Remote Machine',
          status: hostId === 'host_1' ? host1Status : host2Status,
        }),
      },
      providers: {
        list: async ({ hostId }) => {
          providerListHosts.push(hostId);
          return [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }];
        },
      },
      system: {
        usageLimits: async () => ({ 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage }),
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host1Id = JSON.stringify(['host_1', 'antigravity-cli']);

  // Confirm host_1 while connected; host_2 is disconnected and unknown.
  const initialList = await listResources({});
  assert.deepEqual(initialList.resources.map(r => r.scope.hostId), ['host_1']);
  assert.deepEqual(providerListHosts, ['host_1']);

  const host1Initial = await getResource({ resourceId: host1Id, refresh: true });
  assert.equal(host1Initial.usage.status, 'ok');

  // When host_1 disconnects, it stays visible and providers.list is not called for either disconnected host.
  host1Status = 'disconnected';
  providerListHosts.length = 0;
  const disconnectedList = await listResources({});
  assert.deepEqual(disconnectedList.resources.map(r => r.scope.hostId), ['host_1']);
  assert.deepEqual(providerListHosts, []);

  // Reconnecting serves preserved cache on refresh: false.
  host1Status = 'connected';
  const host1Reconnected = await getResource({ resourceId: host1Id, refresh: false });
  assert.equal(host1Reconnected.usage.status, 'ok');
  assert.equal(host1Reconnected.observedAt, host1Initial.observedAt);
});

test('older first discovery cannot revive an absent host', async () => {
  let handlers;
  let releaseOldProvider;
  const oldProviderStarted = new Promise(resolve => {
    releaseOldProvider = resolve;
  });
  let finishOldProvider;
  const oldProviderGate = new Promise(resolve => {
    finishOldProvider = resolve;
  });
  let host2Present = true;
  let listCalls = 0;

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [
          { id: 'host_1', name: 'Primary Machine', status: 'connected' },
          ...(host2Present ? [{ id: 'host_2', name: 'Remote Machine', status: 'connected' }] : []),
        ],
        get: async ({ hostId }) => {
          if (hostId === 'host_2' && !host2Present) {
            throw Object.assign(new Error('Host not found'), { status: 404 });
          }
          return { id: hostId, name: hostId, status: 'connected' };
        },
      },
      providers: {
        list: async ({ hostId }) => {
          if (hostId === 'host_2') {
            listCalls++;
            if (listCalls === 1) {
              releaseOldProvider();
              await oldProviderGate;
            }
          }
          return [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }];
        },
      },
      system: {
        usageLimits: async () => ({ 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage }),
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host2Id = JSON.stringify(['host_2', 'antigravity-cli']);

  const olderDiscovery = listResources({});
  await oldProviderStarted;

  host2Present = false;
  const newerList = await listResources({});
  assert.deepEqual(newerList.resources.map(r => r.scope.hostId), ['host_1']);

  finishOldProvider();
  const olderResult = await olderDiscovery;
  assert.deepEqual(olderResult.resources.map(r => r.scope.hostId), ['host_1']);

  await assert.rejects(getResource({ resourceId: host2Id, refresh: false }), /no longer exists/);
});

test('getResource after deletion and re-add does not join invalidated in-flight work', async () => {
  let handlers;
  let enabled = true;
  let usageCall = 0;
  let releaseSlowGet;
  const slowGetStarted = new Promise(resolve => {
    releaseSlowGet = resolve;
  });
  let finishSlowGet;
  const slowGetGate = new Promise(resolve => {
    finishSlowGet = resolve;
  });

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: 'connected' }],
        get: async ({ hostId }) => ({ id: hostId, name: 'Primary Machine', status: 'connected' }),
      },
      providers: {
        list: async () => enabled ? [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }] : [],
      },
      system: {
        usageLimits: async () => {
          usageCall++;
          if (usageCall === 1) {
            releaseSlowGet();
            await slowGetGate;
          }
          return { 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage };
        },
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host1Id = JSON.stringify(['host_1', 'antigravity-cli']);

  const firstGet = getResource({ resourceId: JSON.stringify(JSON.parse(host1Id), null, 2), refresh: true });
  await slowGetStarted;

  // Rediscovery of the same provider must leave its pending quota read cancellable.
  await listResources({});
  enabled = false;
  await listResources({});
  enabled = true;
  await listResources({});

  const secondGet = await getResource({ resourceId: host1Id, refresh: true });
  assert.equal(secondGet.usage.status, 'ok');
  assert.equal(usageCall, 2);

  finishSlowGet();
  await assert.rejects(firstGet, /no longer exists/);
});

test('older listResources eviction does not poison newer in-flight listResources or getResource', async () => {
  let handlers;
  let enabled = false;
  let callIndex = 0;
  let releaseOlder;
  const olderStarted = new Promise(resolve => {
    releaseOlder = resolve;
  });
  let finishOlder;
  const olderGate = new Promise(resolve => {
    finishOlder = resolve;
  });
  let releaseNewer;
  let newerStartedCount = 0;
  const newerStarted = new Promise(resolve => {
    releaseNewer = resolve;
  });
  let finishNewer;
  const newerGate = new Promise(resolve => {
    finishNewer = resolve;
  });

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: 'connected' }],
        get: async ({ hostId }) => ({ id: hostId, name: 'Primary Machine', status: 'connected' }),
      },
      providers: {
        list: async () => {
          callIndex++;
          if (callIndex === 1) {
            releaseOlder();
            await olderGate;
            return [];
          }
          newerStartedCount++;
          if (newerStartedCount === 2) releaseNewer();
          await newerGate;
          return enabled ? [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }] : [];
        },
      },
      system: {
        usageLimits: async () => ({ 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage }),
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host1Id = JSON.stringify(['host_1', 'antigravity-cli']);

  const olderList = listResources({});
  await olderStarted;

  enabled = true;
  const newerList = listResources({});
  const newerGet = getResource({ resourceId: host1Id, refresh: true });
  await newerStarted;

  finishOlder();
  const olderResult = await olderList;
  assert.deepEqual(olderResult.resources, []);

  finishNewer();
  const [newerListResult, newerGetResult] = await Promise.all([newerList, newerGet]);
  assert.deepEqual(newerListResult.resources.map(r => r.scope.hostId), ['host_1']);
  assert.equal(newerGetResult.usage.status, 'ok');
});

test('stale getResource empty providers.list does not evict a resource confirmed by newer listResources', async () => {
  let handlers;
  let enabled = false;
  let host1Status = 'connected';
  let providerCalls = 0;
  let releaseOldGet;
  const oldGetStarted = new Promise(resolve => {
    releaseOldGet = resolve;
  });
  let finishOldGet;
  const oldGetGate = new Promise(resolve => {
    finishOldGet = resolve;
  });

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: host1Status }],
        get: async ({ hostId }) => ({ id: hostId, name: 'Primary Machine', status: host1Status }),
      },
      providers: {
        list: async () => {
          providerCalls++;
          if (providerCalls === 1) {
            releaseOldGet();
            await oldGetGate;
            return [];
          }
          return enabled ? [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }] : [];
        },
      },
      system: {
        usageLimits: async () => ({ 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage }),
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host1Id = JSON.stringify(['host_1', 'antigravity-cli']);

  const oldGet = getResource({ resourceId: host1Id, refresh: true });
  await oldGetStarted;

  enabled = true;
  const newerList = await listResources({});
  assert.deepEqual(newerList.resources.map(r => r.scope.hostId), ['host_1']);

  // A getResource issued after newerList must not join the superseded oldGet.
  const freshGet = await getResource({ resourceId: host1Id, refresh: true });
  assert.equal(freshGet.usage.status, 'ok');

  finishOldGet();
  await assert.rejects(oldGet, /no longer exists/);

  host1Status = 'disconnected';
  const disconnectedList = await listResources({});
  assert.deepEqual(disconnectedList.resources.map(r => r.scope.hostId), ['host_1']);
});

test('evicted getResource rejects instead of returning stale observedAt on provider lookup error', async () => {
  let handlers;
  let enabled = true;
  let failNextProviderLookup = false;
  let releaseSlowGet;
  const slowGetStarted = new Promise(resolve => {
    releaseSlowGet = resolve;
  });
  let finishSlowGet;
  const slowGetGate = new Promise(resolve => {
    finishSlowGet = resolve;
  });

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: 'connected' }],
        get: async ({ hostId }) => ({ id: hostId, name: 'Primary Machine', status: 'connected' }),
      },
      providers: {
        list: async () => {
          if (failNextProviderLookup) {
            failNextProviderLookup = false;
            releaseSlowGet();
            await slowGetGate;
            throw new Error('Transient RPC failure');
          }
          return enabled ? [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Antigravity CLI' }] : [];
        },
      },
      system: {
        usageLimits: async () => ({ 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage }),
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];
  const getResource = handlers['provider-usage.v1.getResource'];
  const host1Id = JSON.stringify(['host_1', 'antigravity-cli']);

  const initial = await getResource({ resourceId: host1Id, refresh: true });
  assert.equal(initial.usage.status, 'ok');
  assert.ok(initial.observedAt !== null);

  failNextProviderLookup = true;
  const slowGet = getResource({ resourceId: host1Id, refresh: true });
  await slowGetStarted;

  enabled = false;
  await listResources({});

  finishSlowGet();
  await assert.rejects(slowGet, /no longer exists/);
});

test('older listResources does not overwrite newer knownResources label', async () => {
  let handlers;
  let host1Status = 'connected';
  let displayName = 'Old Label';
  let providerCalls = 0;
  let releaseOlder;
  const olderStarted = new Promise(resolve => {
    releaseOlder = resolve;
  });
  let finishOlder;
  const olderGate = new Promise(resolve => {
    finishOlder = resolve;
  });

  registerAntigravityUsageSource({
    pluginId: 'antigravity-cli',
    rpc: { register(_contract, registered) { handlers = registered; } },
    sdk: {
      hosts: {
        list: async () => [{ id: 'host_1', name: 'Primary Machine', status: host1Status }],
      },
      providers: {
        list: async () => {
          providerCalls++;
          if (providerCalls === 1) {
            releaseOlder();
            await olderGate;
            return [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName: 'Old Label' }];
          }
          return [{ id: 'antigravity-cli', pluginId: 'antigravity-cli', displayName }];
        },
      },
      system: {
        usageLimits: async () => ({ 'antigravity-cli': normalizeAntigravityUsageOutput(SAMPLE_USAGE_JSON).usage }),
      },
    },
  });

  const listResources = handlers['provider-usage.v1.listResources'];

  const olderList = listResources({});
  await olderStarted;

  displayName = 'New Label';
  const newerList = await listResources({});
  assert.equal(newerList.resources[0].label, 'New Label');

  finishOlder();
  await olderList;

  host1Status = 'disconnected';
  const disconnectedList = await listResources({});
  assert.equal(disconnectedList.resources[0].label, 'New Label');
});
