import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import plugin from '../server.ts';
import { experimental_acpLaunchSpecSchema } from '@get-bb/plugin-sdk/provider-bridge/acp';

test('registers a native ACP provider without changing credentials or bypassing approvals', async () => {
  const declarations = [];
  await plugin({
    settings: {
      define(descriptors) {
        assert.equal(descriptors.autoApprove.default, false);
        assert.equal(descriptors.sandbox.default, false);
        assert.equal(descriptors.subagentsDisabled.default, false);
        assert.equal(descriptors.commandDescriptionsEnabled.default, true);
        assert.equal(Object.hasOwn(descriptors, 'profileRoutingEnabled'), false);
        assert.equal(descriptors.enabled.default, true);
        assert.equal(descriptors.enabled.label, 'Enable Antigravity provider');
        assert.equal(descriptors.usageEnabled.default, true);
        assert.equal(descriptors.usageEnabled.label, 'Enable usage reporting');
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
  assert.equal(spec.permissionCli, undefined);
  assert.deepEqual(provider.capabilities.permissionModes, ['accept-edits', 'full']);
  assert.deepEqual(provider.capabilities.reasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(provider.maintenance, { health: true, usage: true, installation: false });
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
      namedExports: { antigravityUsageHostContract, readAntigravityProviderUsage: readUsage },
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


test('sandbox is opt-in and only changes fixed CLI arguments', async () => {
  let provider;
  await plugin({
    settings: { define() { return { get: async () => ({ enabled: true }), onChange() {} }; } },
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
  assert.ok(provider.experimental_nativeSkillRoots.project.includes('.agents/skills'));
  assert.equal(provider.capabilities.fork, 'none');
  assert.equal(provider.capabilities.supportsManualCompaction, true);
});
