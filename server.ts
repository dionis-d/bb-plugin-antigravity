import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { ANTIGRAVITY_ACP_DIALECT_ID } from "./dialect.ts";
import { registerAntigravityUsageSource } from "./usage.ts";

const launchSpec = {
  displayName: "Antigravity CLI",
  command: "agy",
  args: ["acp", "--disable-telemetry"],
  env: {},
  permissionCli: { full: ["--dangerously-skip-permissions"], insertAfterArgs: 1 },
};

type ProviderMode = "plugin" | "builtin" | "both";

function normalizeProviderMode(value: unknown): ProviderMode {
  return value === "plugin" || value === "builtin" || value === "both" ? value : "plugin";
}

export default async function antigravity(bb: BbPluginApi) {
  const settings = bb.settings.define({
    providerMode: {
      type: "select",
      label: "Antigravity provider",
      description:
        "Choose which Antigravity provider appears in BB. If you select Antigravity CLI only, the plugin disables BB's built-in Antigravity provider. If you select the built-in provider only, it reports usage when it has usage support. On other hosts, the plugin can report usage. If you hide Antigravity CLI, active Antigravity CLI turns continue.",
      options: ["plugin", "builtin", "both"],
      experimental_optionLabels: {
        plugin: "Antigravity CLI (this plugin only)",
        builtin: "BB's built-in Antigravity provider",
        both: "Show both providers",
      },
      default: "plugin",
    },
    usageEnabled: {
      type: "boolean",
      label: "Enable usage reporting",
      description: "Let the plugin report Antigravity quota limits and reset times. If the built-in provider has usage support on a host, BB controls its usage report.",
      default: true,
    },
    autoApprove: {
      type: "boolean",
      label: "Automatically approve ACP permission requests",
      description: "In Accept edits, approve requests on new turns, including commands outside the sandbox.",
      default: false,
    },
    sandbox: {
      type: "boolean",
      label: "Request CLI terminal sandbox",
      description: "Request sandboxing for new threads on supported hosts. Off inherits CLI settings. Full access can approve commands outside the sandbox.",
      default: false,
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Disable provider subagents",
      description: "Prevent Antigravity CLI from using its native subagent tools so agents use bb for delegation.",
      default: false,
    },
    commandDescriptionsEnabled: {
      type: "boolean",
      label: "Show command descriptions",
      description: "Display Antigravity tool summaries on command execution cards.",
      default: true,
    },
  });
  const initial = await settings.get();
  let currentMode = normalizeProviderMode(initial.providerMode);
  let providerEnabled = currentMode !== "builtin";
  let usageEnabled = initial.usageEnabled !== false;
  const builtinProviderId = "acp-antigravity";
  const disabledBuiltinKey = "disabledBuiltinAntigravity";
  let disabledBuiltinAntigravity = false;
  let reconciliation = Promise.resolve();
  function reconcileBuiltinProvider(mode: ProviderMode) {
    reconciliation = reconciliation.then(async () => {
      try {
        const providers = bb.sdk?.providers;
        if (!providers?.catalog || !providers.setEnabled) return;
        const kv = bb.storage?.kv;
        if (mode === "both") {
          const disabledByPlugin = kv ? await kv.get(disabledBuiltinKey) : disabledBuiltinAntigravity;
          if (disabledByPlugin !== true) return;
        }

        const entry = (await providers.catalog()).find(provider => provider.id === builtinProviderId);
        if (mode === "plugin") {
          if (entry?.enabled !== true) return;
          try {
            await kv?.set(disabledBuiltinKey, true);
            disabledBuiltinAntigravity = true;
            await providers.setEnabled({ providerId: builtinProviderId, enabled: false });
          } catch (error) {
            disabledBuiltinAntigravity = false;
            try {
              await kv?.delete(disabledBuiltinKey);
            } catch {
              bb.log?.warn("Could not clear the built-in Antigravity provider disable state.");
            }
            throw error;
          }
        } else {
          if (entry?.enabled === false) {
            await providers.setEnabled({ providerId: builtinProviderId, enabled: true });
          }
          await kv?.delete(disabledBuiltinKey);
          disabledBuiltinAntigravity = false;
        }
      } catch (error) {
        bb.log?.warn(`Could not update the built-in Antigravity provider: ${String(error)}`);
      }
    });
    return reconciliation;
  }

  const usageSource = registerAntigravityUsageSource(bb, { usageEnabled, providerEnabled });
  const register = () => bb.providers.register({
    id: "antigravity-cli",
    displayName: "Antigravity CLI",
    icon: "./assets/provider.svg",
    family: "antigravity",
    strings: {
      signInHint: "Run `agy acp --login` on this machine, then retry.",
      expiredHint: "Run `agy acp --login` on this machine to refresh your sign-in.",
      installUrl: "https://antigravity.google/docs/getting-started?tab=cli",
    },
    experimental_bridgeOptions: {
      acpLaunchSpec: launchSpec,
      acpDialect: ANTIGRAVITY_ACP_DIALECT_ID,
    },
    deriveProviderOptions({ settings }) {
      return {
        autoApprove: settings.autoApprove === true,
        providerSubagentsEnabled: settings.subagentsDisabled !== true,
        commandDescriptionsEnabled: settings.commandDescriptionsEnabled !== false,
        acpDialect: ANTIGRAVITY_ACP_DIALECT_ID,
        acpLaunchSpec: {
          ...launchSpec,
          args: [...launchSpec.args, ...(settings.sandbox === true ? ["--sandbox"] : [])],
        },
      };
    },
    experimental_nativeSkillRoots: {
      user: [".gemini/antigravity-cli/skills", ".gemini/skills", ".gemini/config/skills", ".agents/skills"],
      project: [".agents/skills", ".agent/skills"].map(path => ({ path, ancestors: true })),
    },
    experimental_resolvesNativeRoots: true,
    serviceTiers: [{ id: "default", label: "Default" }, { id: "fast", label: "Fast" }],
    experimental_visibility: "always",
    maintenance: { health: true, usage: usageEnabled, installation: false },
    capabilities: {
      supportsServiceTier: true,
      supportsNativeUserQuestion: false,
      // BB reads this declaration across all hosts. The ACP bridge checks each fork's CLI handshake.
      fork: "tip",
      supportsManualCompaction: true,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ["accept-edits", "full"],
      reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
    },
    composerActions: [],
    models: { fallback: [], scope: "workspace" },
  });
  let registration = providerEnabled ? register() : undefined;
  void reconcileBuiltinProvider(currentMode);
  settings.onChange(next => {
    const mode = normalizeProviderMode(next.providerMode);
    const enabled = mode !== "builtin";
    const nextUsageEnabled = next.usageEnabled !== false;
    const replaceProvider = enabled !== providerEnabled || (enabled && nextUsageEnabled !== usageEnabled);
    providerEnabled = enabled;
    usageEnabled = nextUsageEnabled;
    if (replaceProvider) {
      registration?.dispose();
      registration = providerEnabled ? register() : undefined;
    }
    usageSource.update({ usageEnabled, providerEnabled });
    if (mode !== currentMode) {
      currentMode = mode;
      void reconcileBuiltinProvider(mode);
    }
  });
}

