import { experimental_acpLaunchSpecSchema, experimental_acpProviderBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";
import { experimental_defineHostEntry, experimental_nativeRootsHostContract } from "@get-bb/plugin-sdk/host";
import { homedir } from "node:os";
import { resolvePluginSkills } from "./native-roots.ts";
import {
  threadStartParamsSchema,
  threadResumeParamsSchema,
  threadForkParamsSchema,
  threadStopParamsSchema,
  threadDiscardParamsSchema,
  isStandaloneBuiltinCompactCommand,
  turnStartParamsSchema,
  turnSteerParamsSchema,
} from "@get-bb/plugin-sdk/provider-bridge";
import type { ProviderHealthResult, ProviderInstallationStatus } from "@get-bb/plugin-sdk/provider-bridge";
import { createBackgroundTaskTracker, defaultBackgroundTaskStatePath } from "./background-tasks.ts";
import { ANTIGRAVITY_ACP_DIALECT_ID, applyThreadCommandDescriptions, onToolUpdate, registerAntigravityAcpDialect } from "./dialect.ts";
import { modeControlOutput } from "./mode-controls.ts";
import { mapPromptMode } from "./prompt-mode.ts";
import { BB_SUBAGENT_DELEGATION_INSTRUCTIONS, interceptSubagentApproval, isSubagentApprovalForDisabledThread, isSubagentsDisabled, resolveProviderSubagentsEnabled, snapshotSubagentThread, transformSubagentRequest, usesRestrictedFullAccess } from "./subagents.ts";
import { antigravityUsageHostContract, readAntigravityProviderUsage } from "./usage.ts";
import { resolveAntigravityLaunchSpec } from "./cli.ts";
import { createCompactionVerifier } from "./compaction.ts";

export default experimental_defineHostEntry({
  contract: { ...antigravityUsageHostContract, ...experimental_nativeRootsHostContract },
  handlers: {
    resolveNativeRoots: ({ providerId, cwd }) =>
      providerId === "antigravity-cli" ? resolvePluginSkills(homedir(), cwd) : {},
    readUsage: async (_, ctx) => readAntigravityProviderUsage({ cwd: ctx?.experimental_paths?.tempDir }),
  },
});

let rawStdoutWrite: typeof process.stdout.write | null = null;
let compaction: ReturnType<typeof createCompactionVerifier>;
let backgroundTaskTracker: ReturnType<typeof createBackgroundTaskTracker>;

function parseUsageRequest(parsed: unknown): { id: string | number; command: string; cwd?: string; env?: Record<string, string> } | null {
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (record.method !== "provider/usage") return null;
  const id = record.id;
  if (typeof id !== "string" && typeof id !== "number") return null;
  const params = record.params && typeof record.params === "object" ? (record.params as Record<string, unknown>) : undefined;
  const providerOptions =
    params?.providerOptions && typeof params.providerOptions === "object"
      ? (params.providerOptions as Record<string, unknown>)
      : undefined;
  const spec = experimental_acpLaunchSpecSchema.safeParse(providerOptions?.acpLaunchSpec);
  return {
    id,
    command: spec.success ? spec.data.command : "agy",
    cwd: spec.success ? spec.data.cwd : undefined,
    env: spec.success ? spec.data.env : undefined,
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

let stdoutFilterInstalled = false;
type ApprovalPolicy = {
  permissionMode: string;
  permissionEscalation: string | null;
  autoApprove: boolean;
};
const approvalPolicies = new Map<string, ApprovalPolicy>();
const commandDescriptionsThreads = new Map<string, boolean>();
const activeThreads = new Map<string, string>();
const openTurns = new Set<string>();
const firstRestoredTurns = new Set<string>();
const userTurns = new Map<string, { accepted: boolean }>();
const openingThreads = new Map<string, { cancelled: boolean; restoring?: string }>();
const closingThreads = new Set<string>();
const completions = new Map<string | number, (message: any) => void | "hide">();
const lifecycleSchemas = new Map<string, { safeParse(params: unknown): { success: boolean } }>([
  ["thread/start", threadStartParamsSchema],
  ["thread/resume", threadResumeParamsSchema],
  ["thread/fork", threadForkParamsSchema],
  ["thread/stop", threadStopParamsSchema],
  ["thread/discard", threadDiscardParamsSchema],
]);

function clearThreadPolicy(threadId: string) {
  const stop = { method: "thread/stop", params: { threadId } };
  rememberApprovalSetting(stop);
  transformSubagentRequest("", stop);
  userTurns.delete(threadId);
  firstRestoredTurns.delete(threadId);
  activeThreads.delete(threadId);
  openTurns.delete(threadId);
  compaction.release(threadId);
}

function sourceIsBusy(providerThreadId: string) {
  for (const setup of openingThreads.values()) {
    if (setup.restoring === providerThreadId) return true;
  }
  for (const [threadId, session] of activeThreads) {
    if (session === providerThreadId && (userTurns.has(threadId) || openTurns.has(threadId) ||
        compaction.isPending(threadId) || backgroundTaskTracker.isHoldingTurn(threadId) ||
        openingThreads.has(threadId) || closingThreads.has(threadId))) return true;
  }
  return false;
}

function snapshotPolicy(threadId: string) {
  const restoreSubagents = snapshotSubagentThread(threadId);
  const approval = approvalPolicies.get(threadId);
  const descriptions = commandDescriptionsThreads.get(threadId);
  return () => {
    restoreSubagents();
    if (approval === undefined) approvalPolicies.delete(threadId);
    else approvalPolicies.set(threadId, approval);
    if (descriptions === undefined) commandDescriptionsThreads.delete(threadId);
    else commandDescriptionsThreads.set(threadId, descriptions);
  };
}

function finishCancelledSetup(threadId: string, providerThreadId: string) {
  // Stop may have arrived before the SDK registered its new process. Keep the
  // reservation until that late session has actually been released.
  const id = crypto.randomUUID();
  completions.set(id, message => {
    openingThreads.delete(threadId);
    if (!message.error) clearThreadPolicy(threadId);
    else activeThreads.set(threadId, providerThreadId);
    return "hide";
  });
  queueMicrotask(() => experimental_acpProviderBridge.handleLine(JSON.stringify({
    jsonrpc: "2.0", id, method: "thread/stop",
    params: { threadId, providerThreadId, intent: "release", activeTurnId: null },
  })));
}

function observeThreadReply(line: string): string[] {
  let message;
  try { message = JSON.parse(line); } catch { return [line]; }
  const complete = completions.get(message?.id);
  if (complete && !message.method && (message.result || message.error)) {
    completions.delete(message.id);
    if (complete(message) === "hide") return [];
    line = JSON.stringify(message);
  }
  if (message?.method === "thread/delta") {
    const { threadId, deltas } = message.params;
    if (Array.isArray(deltas)) {
      for (const delta of deltas) {
        if (delta.kind === "turn.open") openTurns.add(threadId);
        if (delta.kind === "turn.boundary" || (delta.kind === "provider.error" && delta.settlesTurn)) openTurns.delete(threadId);
      }
    }
    const turn = userTurns.get(threadId);
    if (turn?.accepted && Array.isArray(deltas)) {
      const boundary = deltas.find(delta => delta.kind === "turn.boundary");
      if (boundary || deltas.some(delta => delta.kind === "provider.error" && delta.settlesTurn)) {
        userTurns.delete(threadId);
        if (boundary?.status === "completed") firstRestoredTurns.delete(threadId);
      }
    }
  }
  return [line];
}

function unsupportedSessionMessage(request: Record<string, any> | null): string | undefined {
  const method = request?.method;
  const params = request?.params;
  if (method !== "thread/start" && method !== "thread/resume" && method !== "thread/fork" && method !== "turn/start" && method !== "turn/steer") return;

  const providerThreadId = method === "thread/fork" ? params?.sourceProviderThreadId : params?.providerThreadId;
  if (typeof providerThreadId === "string" && providerThreadId.startsWith("antigravity-profile:")) {
    return "Antigravity profile routing was removed. Start a new Antigravity thread.";
  }
  const args = params?.options?.providerOptions?.acpLaunchSpec?.args;
  if (Array.isArray(args) && args[0] === "acp" && args.some(arg =>
    typeof arg === "string" && /^--(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/.test(arg))) {
    return "Antigravity profile overrides are no longer supported.";
  }
}

export function rememberApprovalSetting(request: any) {
  if (request?.method === "thread/stop" || request?.method === "thread/discard") {
    const threadId = request?.params?.threadId;
    if (typeof threadId === "string") {
      approvalPolicies.delete(threadId);
      commandDescriptionsThreads.delete(threadId);
    }
    return;
  }
  const schema = request?.method === "thread/start" ? threadStartParamsSchema
    : request?.method === "thread/resume" ? threadResumeParamsSchema
    : request?.method === "thread/fork" ? threadForkParamsSchema
    : request?.method === "turn/start" ? turnStartParamsSchema : null;
  const parsed = schema?.safeParse(request.params);
  if (parsed?.success) {
    const providerOptions = parsed.data.options.providerOptions;
    if (typeof providerOptions?.commandDescriptionsEnabled === "boolean") {
      commandDescriptionsThreads.set(parsed.data.threadId, providerOptions.commandDescriptionsEnabled);
    }
    const { permissionMode, permissionEscalation } = parsed.data.options;
    approvalPolicies.set(parsed.data.threadId, {
      permissionMode, permissionEscalation, autoApprove: providerOptions?.autoApprove === true,
    });
  }
}

function applyAntigravityDefaults(line: string, parsed: unknown): { line: string; parsed: unknown } {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { line, parsed };
  const record = parsed as Record<string, any>;
  const params = record.params && typeof record.params === "object" && !Array.isArray(record.params)
    ? (record.params as Record<string, any>)
    : null;
  if (!params) return { line, parsed };
  const options = params.options && typeof params.options === "object" && !Array.isArray(params.options)
    ? (params.options as Record<string, any>)
    : null;
  const providerOptions = options?.providerOptions && typeof options.providerOptions === "object" && !Array.isArray(options.providerOptions)
    ? (options.providerOptions as Record<string, any>)
    : null;
  if (providerOptions && (!providerOptions.acpDialect || providerOptions.acpDialect === "acp" ||
      providerOptions.acpDialect === "antigravity")) {
    const updated = {
      ...record,
      params: {
        ...params,
        options: {
          ...options,
          providerOptions: {
            ...providerOptions,
            acpDialect: ANTIGRAVITY_ACP_DIALECT_ID,
          },
        },
      },
    };
    return { line: JSON.stringify(updated), parsed: updated };
  }
  return { line, parsed };
}

export function interceptApproval(line: string): boolean {
  if (interceptSubagentApproval(line)) return true;
  let message: any;
  try { message = JSON.parse(line); } catch { return false; }
  if (isSubagentApprovalForDisabledThread(message)) return false;
  const policy = approvalPolicies.get(message?.params?.threadId);
  const autoApprove = policy?.autoApprove && policy.permissionMode === "accept-edits" && policy.permissionEscalation === "ask";
  if (message?.jsonrpc !== "2.0" || message.method !== "interaction/request" ||
      (typeof message.id !== "string" && typeof message.id !== "number") ||
      !(autoApprove || usesRestrictedFullAccess(message.params?.threadId))) return false;
  const payload = message.params?.payload;
  if (payload?.kind !== "approval" || typeof payload.subject?.itemId !== "string" ||
      !["command", "file_change", "tool_use"].includes(payload.subject.kind) ||
      !(payload.reason === null || typeof payload.reason === "string") ||
      !Array.isArray(payload.availableDecisions) ||
      !payload.availableDecisions.every((value: unknown) => ["allow_once", "allow_for_session", "deny"].includes(value as string))) return false;
  const subject = payload.subject;
  if (subject.kind === "command" && (typeof subject.command !== "string" || !Array.isArray(subject.actions) || !(subject.cwd === null || typeof subject.cwd === "string") || subject.sessionGrant !== null)) return false;
  if (subject.kind === "file_change" && (!(subject.writeScope === null || typeof subject.writeScope === "string") || subject.sessionGrant !== null)) return false;
  if (subject.kind === "tool_use" && (typeof subject.tool !== "string" || typeof subject.presentation?.icon?.glyph !== "string" || typeof subject.presentation?.label?.pending !== "string" || typeof subject.presentation?.label?.completed !== "string")) return false;
  const decisions = payload.availableDecisions;
  const decision = decisions.includes("allow_once") ? "allow_once" : decisions.includes("allow_for_session") ? "allow_for_session" : null;
  if (!decision) return false;
  queueMicrotask(() => experimental_acpProviderBridge.handleLine(JSON.stringify({
    jsonrpc: "2.0", id: message.id, result: { decision, grantedPermissions: null },
  })));
  return true;
}
function ensureStdoutFilter() {
  if (stdoutFilterInstalled) return;
  stdoutFilterInstalled = true;
  registerAntigravityAcpDialect();
  const write = process.stdout.write.bind(process.stdout);
  rawStdoutWrite = write;
  compaction = createCompactionVerifier();
  backgroundTaskTracker = createBackgroundTaskTracker({
    persistPath: defaultBackgroundTaskStatePath(),
    onAsyncDeltas(threadId, deltas) {
      if (!deltas.length) return;
      write(`${JSON.stringify({ jsonrpc: "2.0", method: "thread/delta", params: { threadId, deltas } })}\n`);
    },
  });
  onToolUpdate(event => {
    backgroundTaskTracker.recordToolEvent(event as any);
  });
  const output = modeControlOutput(
    interceptApproval,
    line => observeThreadReply(line).flatMap(reply =>
      backgroundTaskTracker.processStdoutLine(applyThreadCommandDescriptions(reply, commandDescriptionsThreads))),
    compaction.verify,
  );
  output.on("data", chunk => write(chunk));
  process.stdout.write = ((chunk: any, encodingOrCallback?: any, callback?: any) =>
    output.write(chunk, encodingOrCallback, callback)) as typeof process.stdout.write;
}

export const experimental_providerBridge = {
  ...experimental_acpProviderBridge,
  start() {
    ensureStdoutFilter();
  },
  handleLine(line: string) {
    ensureStdoutFilter();
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { parsed = null; }
    const request = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, any>)
      : null;
    const unsupportedSession = unsupportedSessionMessage(request);
    if (unsupportedSession) {
      const id = request?.id;
      if (request?.jsonrpc === "2.0" && (typeof id === "string" || typeof id === "number")) {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: unsupportedSession } })}\n`);
      }
      return;
    }

    if (request?.method !== "initialize" && !resolveAntigravityLaunchSpec(parsed)) {
      const id = request?.id;
      if (request?.jsonrpc === "2.0" && (typeof id === "string" || typeof id === "number")) {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...missingCliResponse(request.method) })}\n`);
      }
      return;
    }

    const method = request?.method;
    const threadId = request?.params?.threadId;
    const lifecycle = lifecycleSchemas.get(method);
    const closing = method === "thread/stop" || method === "thread/discard";
    const opening = openingThreads.get(threadId);
    const busy = !!opening || closingThreads.has(threadId);
    const validId = request?.jsonrpc === "2.0" && (typeof request.id === "string" || typeof request.id === "number");
    const occupiedFork = method === "thread/fork" && (activeThreads.has(threadId) || busy);
    const blockedBySetup = busy && (closing ? closingThreads.has(threadId) || method === "thread/discard" : lifecycle || method === "turn/start" || method === "turn/steer");
    const competingTurn = method === "turn/start" && userTurns.has(threadId);
    if (validId && (occupiedFork || blockedBySetup || competingTurn)) {
      const message = occupiedFork ? "Fork destination threadId is already in use."
        : competingTurn ? "A turn is already active." : "Thread setup or shutdown is in progress.";
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message } })}\n`);
      return;
    }
    const schema = lifecycle ?? (method === "turn/start" ? turnStartParamsSchema
      : method === "turn/steer" ? turnSteerParamsSchema : undefined);
    if (schema && (!validId || !schema.safeParse(request?.params).success)) {
      experimental_acpProviderBridge.handleLine(applyAntigravityDefaults(JSON.stringify(parsed), parsed).line);
      return;
    }
    if (method === "thread/discard" && activeThreads.get(threadId) !== request!.params.providerThreadId) {
      // A discard for a superseded session is already satisfied. Do not pass it
      // through the thread-keyed tracker or translate it into an SDK release.
      experimental_acpProviderBridge.handleLine(line);
      return;
    }
    if (method === "thread/fork" && sourceIsBusy(request!.params.sourceProviderThreadId)) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request!.id, error: { code: -32000, message: "Wait for the source thread to finish before forking." } })}\n`);
      return;
    }

    if (parsed !== null) line = JSON.stringify(parsed);
    const withDefaults = applyAntigravityDefaults(line, parsed);
    // Runs first: a steer into a held turn is rewritten to turn/start, which the transforms below
    // must then treat like any other turn/start.
    const inbound = backgroundTaskTracker.handleInbound(withDefaults.parsed);
    const routed = inbound.request === withDefaults.parsed
      ? withDefaults
      : { line: JSON.stringify(inbound.request), parsed: inbound.request };
    const routedRequest = routed.parsed as Record<string, any> | null;
    if (routedRequest?.method === "turn/steer") {
      const options = routedRequest.params.options;
      const policy = approvalPolicies.get(threadId);
      const enabled = !isSubagentsDisabled(threadId);
      // SDK 0.6.219 acknowledges the queue before runTurn reconciles these
      // options. There is no host callback when the queued prompt takes over.
      if (policy && (policy.permissionMode !== options.permissionMode ||
          policy.permissionEscalation !== options.permissionEscalation ||
          policy.autoApprove !== (options.providerOptions?.autoApprove === true) ||
          enabled !== resolveProviderSubagentsEnabled(options.providerOptions, enabled))) {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: routedRequest.id, error: {
          code: -32000, message: "Permission settings changed. Wait for the current turn to finish, then send this input as a new turn.",
        } })}\n`);
        return;
      }
    }
    const turn = routedRequest?.method === "turn/start" ? turnStartParamsSchema.safeParse(routedRequest.params) : undefined;
    const rollback = (lifecycle && !closing || turn?.success) ? snapshotPolicy(threadId) : undefined;
    // Keep the active policy until release completes. Setup and prompt permission
    // requests can arrive before their corresponding JSON-RPC success responses.
    const subagentTransformed = closing ? { ...routed, providerSubagentsEnabled: true }
      : transformSubagentRequest(routed.line, routed.parsed);
    if (!closing) {
      rememberApprovalSetting(routed.parsed);
      const descriptions = routedRequest?.params?.options?.providerOptions?.commandDescriptionsEnabled;
      if (!lifecycle && !turn && typeof threadId === "string" && typeof descriptions === "boolean") {
        commandDescriptionsThreads.set(threadId, descriptions);
      }
    }
    const closeDeltas = inbound.deltas;
    if (closeDeltas.length > 0) {
      const stopThreadId = (subagentTransformed.parsed as Record<string, any> | null)?.params?.threadId;
      if (typeof stopThreadId === "string") {
        const write = rawStdoutWrite ?? process.stdout.write.bind(process.stdout);
        write(`${JSON.stringify({ jsonrpc: "2.0", method: "thread/delta", params: { threadId: stopThreadId, deltas: closeDeltas } })}\n`);
      }
    }
    const usageRequest = parseUsageRequest(subagentTransformed.parsed);
    if (usageRequest !== null) {
      void readAntigravityProviderUsage({
        command: usageRequest.command,
        cwd: usageRequest.cwd,
        env: { ...process.env, ...usageRequest.env },
      }).then(result => {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: usageRequest.id, result })}\n`);
      }).catch(error => {
        const result = {
          supported: true,
          usage: {
            status: "error",
            message: error instanceof Error ? error.message : "Antigravity CLI usage could not be collected.",
            planLabel: null,
            accountEmail: null,
          },
        };
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: usageRequest.id, result })}\n`);
      });
      return;
    }
    const compactError = compaction.prepare(subagentTransformed.parsed);
    if (compactError) {
      rollback?.();
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request?.id, error: { code: -32000, message: compactError } })}\n`);
      return;
    }
    let forwardedLine = mapPromptMode(subagentTransformed.line, subagentTransformed.parsed);
    if (closing) {
      closingThreads.add(threadId);
      if (opening) opening.cancelled = true;
      completions.set(request!.id, reply => {
        closingThreads.delete(threadId);
        if (!reply.error && !openingThreads.has(threadId)) clearThreadPolicy(threadId);
      });
      if (method === "thread/discard") {
        // The SDK's discard handler is only an acknowledgement.
        forwardedLine = JSON.stringify({ ...request, method: "thread/stop",
          params: { ...request!.params, intent: "release", activeTurnId: null } });
      }
    } else if (lifecycle) {
      const attempt = { cancelled: false, restoring: method === "thread/resume" ? request!.params.providerThreadId : undefined };
      openingThreads.set(threadId, attempt);
      completions.set(request!.id, reply => {
        if (attempt.cancelled && reply.result?.providerThreadId) {
          finishCancelledSetup(threadId, reply.result.providerThreadId);
          delete reply.result;
          reply.error = { code: -32000, message: "Thread setup was stopped." };
          return;
        }
        openingThreads.delete(threadId);
        if (reply.error) {
          if (attempt.cancelled) clearThreadPolicy(threadId);
          else rollback?.();
          return;
        }
        userTurns.delete(threadId);
        activeThreads.set(threadId, reply.result.providerThreadId);
        if (method === "thread/fork" || method === "thread/resume") firstRestoredTurns.add(threadId);
        else firstRestoredTurns.delete(threadId);
      });
    }
    if (turn?.success && validId && isStandaloneBuiltinCompactCommand(turn.data.input)) {
      completions.set(request.id, reply => {
        if (reply.error) rollback?.();
      });
    } else if (turn?.success && validId) {
      if (firstRestoredTurns.has(threadId) && !subagentTransformed.providerSubagentsEnabled) {
        // The SDK clears pending instructions on fork/load. Use its first-prompt
        // fallback with a fixed plugin instruction in a separate input block.
        const forwarded = JSON.parse(forwardedLine);
        forwarded.params.input.unshift({ type: "text", visibility: "agent-only",
          text: `<system_instructions>\n${BB_SUBAGENT_DELEGATION_INSTRUCTIONS}\n</system_instructions>` });
        forwardedLine = JSON.stringify(forwarded);
      }
      const current = { accepted: false };
      userTurns.set(threadId, current);
      completions.set(request.id, reply => {
        if (userTurns.get(threadId) !== current) return;
        if (reply.error) {
          userTurns.delete(threadId);
          rollback?.();
        } else current.accepted = true;
      });
    }
    experimental_acpProviderBridge.handleLine(forwardedLine);
  },
};
