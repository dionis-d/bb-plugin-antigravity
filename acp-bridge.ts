import type { experimental_acpProviderBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";
import {
  createBridgeIo, createBridgeLineHandler,
  type ProviderHealthResult, type ProviderInstallationStatus,
} from "@get-bb/plugin-sdk/provider-bridge";
import { resolveAntigravityLaunchSpec } from "./cli.ts";
import { ANTIGRAVITY_ACP_DIALECT_ID, BB_ANTIGRAVITY_DIALECT } from "./dialect.ts";

type Bridge = typeof experimental_acpProviderBridge;
type Request = Record<string, any>;
type Extensions = {
  start(): void;
  session(request: Request, forward: Bridge["handleLine"]): void;
  usage(request: Request, forward: Bridge["handleLine"]): void;
};

const sessionMethods = new Set([
  "thread/start", "thread/resume", "thread/fork", "thread/stop", "thread/discard",
  "turn/start", "turn/steer",
]);

// The request is a private copy parsed by BB. Keep explicitly selected third-party dialects.
function selectDialect(options: unknown, dialect: string) {
  if (!options || typeof options !== "object" || Array.isArray(options)) return;
  const provider = options as Record<string, unknown>;
  if (!provider.acpDialect || provider.acpDialect === "acp" ||
      provider.acpDialect === BB_ANTIGRAVITY_DIALECT || provider.acpDialect === ANTIGRAVITY_ACP_DIALECT_ID) {
    provider.acpDialect = dialect;
  }
}

// BB owns the transport and all standard methods. Only session traffic needs
// the extended tool dialect. Replies pass through the tracker for denied tools.
export function withAntigravityExtensions(base: Bridge, extensions: Extensions): Bridge {
  const { send } = createBridgeIo();
  const forward = base.handleLine.bind(base);
  let started = false;
  function startExtensions() {
    if (started) return;
    extensions.start();
    started = true;
  }
  return {
    ...base,
    start(context) {
      startExtensions();
      base.start?.(context);
    },
    handleLine: createBridgeLineHandler({
      handleParsedMessage(parsed) {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          forward(JSON.stringify(parsed));
          return;
        }
        const request = parsed as Request;
        const { method, id, params } = request;
        const validId = request.jsonrpc === "2.0" && (typeof id === "string" || typeof id === "number");
        startExtensions();
        if (method !== "initialize" && !resolveAntigravityLaunchSpec(request)) {
          if (validId) send({ jsonrpc: "2.0", id, ...missingCliResponse(method) });
          return;
        }
        if (sessionMethods.has(method) || !method) {
          selectDialect(params?.options?.providerOptions, ANTIGRAVITY_ACP_DIALECT_ID);
          extensions.session(request, forward);
          return;
        }
        if (method === "model/list" || method === "provider/health" || method === "provider/usage" ||
            method === "provider/installation/status" || method === "provider/installation/run") {
          selectDialect(params?.providerOptions, BB_ANTIGRAVITY_DIALECT);
        }
        if (method === "provider/usage" && validId) {
          extensions.usage(request, forward);
          return;
        }
        forward(JSON.stringify(request));
      },
    }),
  };
}

function missingCliResponse(method: unknown) {
  switch (method) {
    case "provider/health":
      return { result: {
        supported: true,
        health: {
          status: "not_installed",
          statusMessage: null,
          accountEmail: null,
          planLabel: null,
          installedVersion: null,
          minimumSupportedVersion: null,
          canInstall: false,
          canUpdate: false,
          loginCommand: null,
        },
      } satisfies ProviderHealthResult };
    case "provider/usage":
      return { result: { supported: true, usage: { status: "not_installed" } } };
    case "provider/installation/status":
      return { result: {
        executableName: "agy",
        executablePath: null,
        installed: false,
        installSource: "notInstalled",
        currentVersion: null,
        latestVersion: null,
        minimumSupportedVersion: null,
        npmPackageName: null,
        npmGlobalPackageVersion: null,
        installAction: null,
        needsUpdate: false,
        versionUnsupported: false,
      } satisfies ProviderInstallationStatus };
    case "provider/installation/run":
      return { result: { available: false, message: "Antigravity CLI installation and updates are unavailable through BB." } };
    default:
      return { error: { code: -32000, message: "Antigravity CLI (agy) was not found on the agent host." } };
  }
}
