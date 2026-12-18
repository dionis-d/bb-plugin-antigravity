import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import plugin from '../server.ts';
import { ANTIGRAVITY_ACP_DIALECT_ID } from '../dialect.ts';
import { experimental_acpLaunchSpecSchema } from '@get-bb/plugin-sdk/provider-bridge/acp';

test('registers provider capabilities and scopes the CLI permission flag to Full access', async () => {
  const declarations = [];
  await plugin({
    settings: {
      define(descriptors) {
        assert.equal(descriptors.autoApprove.default, false);
        assert.equal(descriptors.sandbox.default, false);
        assert.equal(descriptors.subagentsDisabled.default, false);
        assert.equal(descriptors.commandDescriptionsEnabled.default, true);
        assert.equal(Object.hasOwn(descriptors, 'profileRoutingEnabled'), false);
        assert.equal(Object.hasOwn(descriptors, 'enabled'), false);
        const { providerMode } = descriptors;
        assert.equal(providerMode.type, 'select');
        assert.equal(providerMode.label, 'Antigravity provider');
        assert.equal(providerMode.default, 'plugin');
        assert.deepEqual(providerMode.options, ['plugin', 'builtin', 'both']);
        assert.deepEqual(providerMode.experimental_optionLabels, {
          plugin: 'Antigravity CLI (this plugin only)',
          builtin: "BB's built-in Antigravity provider",
          both: 'Show both providers',
        });
        assert.deepEqual(Object.keys(descriptors).slice(0, 2), ['providerMode', 'usageEnabled']);
        assert.equal(descriptors.usageEnabled.default, true);
        assert.equal(descriptors.usageEnabled.label, 'Enable usage reporting');
        assert.match(providerMode.description, /reports usage when it has usage support/);
        assert.match(descriptors.usageEnabled.description, /If the built-in provider has usage support on a host, BB controls its usage report/);
        return { get: async () => ({}), onChange() {} };
      },
    },
    providers: { register(value) { declarations.push(value); return { dispose() {} }; } },
  });
  assert.equal(declarations.length, 1);
  const provider = declarations[0];
  assert.equal(provider.id, 'antigravity-cli');
  assert.equal(provider.icon, './assets/provider.svg');
  assert.deepEqual(provider.composerActions, []);
  const spec = experimental_acpLaunchSpecSchema.parse(provider.experimental_bridgeOptions.acpLaunchSpec);
  assert.equal(spec.command, 'agy');
  assert.deepEqual(spec.args, ['acp', '--disable-telemetry']);
  assert.deepEqual(spec.env, {});
  assert.equal(spec.cwd, undefined);
  assert.deepEqual(spec.permissionCli, { full: ['--dangerously-skip-permissions'], insertAfterArgs: 1 });
  assert.deepEqual(provider.serviceTiers.map(tier => tier.id), ['default', 'fast']);
  assert.equal(provider.capabilities.supportsServiceTier, true);
  assert.equal(provider.experimental_resolvesNativeRoots, true);
  assert.deepEqual(provider.capabilities.permissionModes, ['accept-edits', 'full']);
  assert.deepEqual(provider.capabilities.reasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(provider.maintenance, { health: true, usage: true, installation: false });
  assert.equal(ANTIGRAVITY_ACP_DIALECT_ID, 'antigravity-cli');
  assert.equal(provider.experimental_bridgeOptions.acpDialect, 'antigravity');
});

test('host entry forwards the RPC temp directory without starting the provider bridge', () => {
  execFileSync(process.execPath, ['--experimental-strip-types', '--experimental-test-module-mocks', '--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    import { antigravityUsageHostContract } from './usage.ts';

    const tempDir = process.argv[1];
    const result = { supported: true, usage: { status: 'not_installed' } };
    const readUsage = mock.fn(async () => result);
    mock.module('./usage.ts', {
      namedExports: { antigravityUsageHostContract, readAntigravityProviderUsage: readUsage, presentAntigravityUsage: mock.fn() },
    });
    const write = process.stdout.write;
    const { default: entry, experimental_providerBridge } = await import('./host.ts');
    assert.equal(process.stdout.write, write);
    assert.equal(entry.experimental_apiVersion, 1);
    assert.equal(typeof experimental_providerBridge.handleLine, 'function');
    assert.deepEqual(await entry.handlers.readUsage({}, { experimental_paths: { tempDir } }), result);
    assert.deepEqual(readUsage.mock.calls[0].arguments, [{ cwd: tempDir }]);
  `, join(tmpdir(), 'bb-usage-rpc-test')], { cwd: fileURLToPath(new URL('..', import.meta.url)) });
});

test('host rewrites legacy ACP dialect IDs before forwarding the request', () => {
  execFileSync(process.execPath, ['--experimental-strip-types', '--experimental-test-module-mocks', '--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    import * as acp from '@get-bb/plugin-sdk/provider-bridge/acp';

    const handleLine = mock.fn();
    mock.module('@get-bb/plugin-sdk/provider-bridge/acp', {
      namedExports: { ...acp, experimental_acpProviderBridge: { ...acp.experimental_acpProviderBridge, handleLine } },
    });
    const { experimental_providerBridge: bridge } = await import('./tests/isolated-host.mjs');
    for (const acpDialect of [undefined, 'acp', 'antigravity', 'antigravity-cli', 'custom']) {
      bridge.handleLine(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'thread/start',
        params: { options: { providerOptions: {
          acpDialect,
          acpLaunchSpec: { displayName: 'Fake', command: process.execPath, args: [], env: {} },
        } } },
      }));
      const [line] = handleLine.mock.calls.at(-1).arguments;
      assert.equal(JSON.parse(line).params.options.providerOptions.acpDialect,
        acpDialect === 'custom' ? 'custom' : 'antigravity-cli');
    }
  `], { cwd: fileURLToPath(new URL('..', import.meta.url)) });
});

test('sandbox is opt-in and only changes fixed CLI arguments', async () => {
  let provider;
  await plugin({
    settings: { define() { return { get: async () => ({ providerMode: 'plugin' }), onChange() {} }; } },
    providers: { register(value) { provider = value; return { dispose() {} }; } },
  });
  for (const sandbox of [undefined, false, true, 'true']) {
    const options = provider.deriveProviderOptions({ settings: { sandbox } });
    const spec = experimental_acpLaunchSpecSchema.parse(options.acpLaunchSpec);
    assert.deepEqual(spec.args, ['acp', '--disable-telemetry', ...(sandbox === true ? ['--sandbox'] : [])]);
    assert.equal(spec.command, 'agy');
    assert.deepEqual(spec.env, {});
    assert.equal(options.acpDialect, 'antigravity');
  }
  for (const autoApprove of [undefined, false, true, 'true']) {
    assert.equal(provider.deriveProviderOptions({ settings: { autoApprove } }).autoApprove, autoApprove === true);
  }
  for (const subagentsDisabled of [undefined, false, true, 'true']) {
    assert.equal(
      provider.deriveProviderOptions({ settings: { subagentsDisabled } }).providerSubagentsEnabled,
      subagentsDisabled !== true
    );
  }
  for (const commandDescriptionsEnabled of [undefined, false, true, 'false']) {
    assert.equal(
      provider.deriveProviderOptions({ settings: { commandDescriptionsEnabled } }).commandDescriptionsEnabled,
      commandDescriptionsEnabled !== false
    );
  }
  assert.equal(Object.hasOwn(provider.deriveProviderOptions({ settings: { profileRoutingEnabled: true } }), 'profileRoutingEnabled'), false);
  assert.ok(provider.experimental_nativeSkillRoots.user.includes('.gemini/antigravity-cli/skills'));
  assert.ok(provider.experimental_nativeSkillRoots.user.includes('.agents/skills'));
  assert.deepEqual(provider.experimental_nativeSkillRoots.project, ['.agents/skills', '.agent/skills'].map(path => ({ path, ancestors: true })));
  assert.equal(provider.capabilities.fork, 'tip');
  assert.equal(provider.capabilities.supportsManualCompaction, true);
});
