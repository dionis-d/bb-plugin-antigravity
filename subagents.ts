import { threadStartParamsSchema, threadResumeParamsSchema, threadForkParamsSchema, turnStartParamsSchema, turnSteerParamsSchema } from "@get-bb/plugin-sdk/provider-bridge";
import { experimental_acpProviderBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";

export const ANTIGRAVITY_SUBAGENT_TOOLS: ReadonlySet<string> = new Set(["invoke_subagent", "define_subagent", "manage_subagents", "send_message"]);
const titles = new Set(["invoke subagent", "running subagent", "subagent launched", "define subagent", "defining subagent", "manage subagents", "listing subagents", "stopping subagents", "send message", "messaging subagent"]);

export const BB_SUBAGENT_DELEGATION_INSTRUCTIONS = "Native Antigravity subagent tools (invoke_subagent, define_subagent, manage_subagents, send_message) are disabled for this thread. Do not call invoke_subagent, define_subagent, manage_subagents, or send_message. When you need to delegate work to subagents or run parallel agent tasks, use BB threads via the bb CLI (bb thread spawn --parent-self ..., bb thread wait ..., bb thread tell ...) or perform the task directly in this thread.";

export function isNativeSubagentTool(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const name = value.trim().toLowerCase();
  return ANTIGRAVITY_SUBAGENT_TOOLS.has(name) || titles.has(name) || /^(?:define subagent\s+\S+|message\s+\S+|list subagents|stop subagents?|manage subagents)$/i.test(name);
}

export function resolveProviderSubagentsEnabled(providerOptions: Record<string, unknown> | undefined, previousValue = true): boolean {
  if (providerOptions?.providerSubagentsEnabled === false || providerOptions?.subagentsDisabled === true) return false;
  if (providerOptions?.providerSubagentsEnabled === true || providerOptions?.subagentsDisabled === false) return true;
  return previousValue;
}

export function mergeSubagentInstructions(existing: string | null | undefined, providerSubagentsEnabled: boolean): string | undefined {
  if (providerSubagentsEnabled) return existing ?? undefined;
  if (existing?.includes(BB_SUBAGENT_DELEGATION_INSTRUCTIONS)) return existing;
  return existing ? `${existing}\n\n${BB_SUBAGENT_DELEGATION_INSTRUCTIONS}` : BB_SUBAGENT_DELEGATION_INSTRUCTIONS;
}

function record(value: unknown): Record<string, any> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : undefined;
}

export function createSubagentController(options: { replyToBridge?: (line: string) => void } = {}) {
  const threads = new Map<string, "disabled" | "restricted-full">();
  function isSubagentsDisabled(threadId: string): boolean { return threads.has(threadId); }
  function usesRestrictedFullAccess(threadId: string): boolean { return threads.get(threadId) === "restricted-full"; }
  function clearThread(threadId: string): void { threads.delete(threadId); }
  function snapshotSubagentThread(threadId: string): () => void {
    const previous = threads.get(threadId);
    return () => {
      if (previous === undefined) clearThread(threadId);
      else threads.set(threadId, previous);
    };
  }
  function rememberAndTransformRequest(line: string, parsed?: unknown): { line: string; parsed: unknown; providerSubagentsEnabled: boolean } {
    if (parsed === undefined) { try { parsed = JSON.parse(line); } catch { return { line, parsed: null, providerSubagentsEnabled: true }; } }
    const request = record(parsed);
    const params = record(request?.params);
    const threadId = params?.threadId;
    if (typeof threadId !== "string") return { line, parsed, providerSubagentsEnabled: true };
    if (request?.method === "thread/stop" || request?.method === "thread/discard") {
      clearThread(threadId);
      return { line, parsed, providerSubagentsEnabled: true };
    }
    const schema = request?.method === "thread/start" ? threadStartParamsSchema
      : request?.method === "thread/resume" ? threadResumeParamsSchema
      : request?.method === "thread/fork" ? threadForkParamsSchema
      : request?.method === "turn/start" ? turnStartParamsSchema
      : request?.method === "turn/steer" ? turnSteerParamsSchema : undefined;
    if (!schema) return { line, parsed, providerSubagentsEnabled: !isSubagentsDisabled(threadId) };
    const validated = schema.safeParse(params);
    const requestOptions = record(validated.success ? validated.data.options : params?.options);
    // A steer can be queued while the current prompt still has pending approvals.
    const steer = request?.method === "turn/steer";
    const enabled = steer ? !isSubagentsDisabled(threadId)
      : resolveProviderSubagentsEnabled(record(requestOptions?.providerOptions), request?.method !== "turn/start" || !isSubagentsDisabled(threadId));
    if (enabled) {
      clearThread(threadId);
      return { line, parsed, providerSubagentsEnabled: enabled };
    }
    const originalOptions = record(params?.options) ?? {};
    const instructions = mergeSubagentInstructions(typeof originalOptions.instructions === "string" ? originalOptions.instructions : undefined, false);
    const options: Record<string, unknown> = { ...originalOptions, instructions };
    // The SDK resolves full-mode ACP permissions before emitting an interaction.
    // Use its reviewable policy and keep the original Full intent for other tools.
    const restrictedFull = validated.success && validated.data.options.permissionMode === "full";
    if (!steer) threads.set(threadId, restrictedFull ? "restricted-full" : "disabled");
    if (restrictedFull) {
      Object.assign(options, { permissionMode: "accept-edits", permissionScope: "workspace", approvalReviewer: "user", permissionEscalation: "ask" });
    }
    const providerOptions = originalOptions.providerOptions;
    const launch = providerOptions?.acpLaunchSpec;
    if (Array.isArray(launch?.permissionCli?.full) && launch.permissionCli.full.includes("--dangerously-skip-permissions")) {
      // The SDK launch spec rejects empty arg lists and an empty permissionCli. Omit them.
      const { full: _full, ...permissionCli } = launch.permissionCli;
      const { permissionCli: _cli, ...rest } = launch;
      options.providerOptions = { ...providerOptions, acpLaunchSpec: {
        ...rest, ...(permissionCli.workspaceWrite ? { permissionCli } : {}),
      } };
    }
    const transformed = { ...request, params: { ...params, options } };
    return { line: JSON.stringify(transformed), parsed: transformed, providerSubagentsEnabled: enabled };
  }
  function isSubagentApprovalForDisabledThread(message: unknown): boolean {
    const m = record(message), params = record(m?.params), payload = record(params?.payload), subject = record(payload?.subject);
    return m?.jsonrpc === "2.0" && m.method === "interaction/request" && (typeof m.id === "string" || typeof m.id === "number") && typeof params?.threadId === "string" && isSubagentsDisabled(params.threadId) && payload?.kind === "approval" && subject?.kind === "tool_use" && (isNativeSubagentTool(subject.tool) || isNativeSubagentTool(subject.presentation?.title) || isNativeSubagentTool(subject.presentation?.label?.pending)) && Array.isArray(payload.availableDecisions);
  }
  function isBlockedSubagentApproval(message: unknown): boolean {
    return isSubagentApprovalForDisabledThread(message) && record(record(record(message)?.params)?.payload)!.availableDecisions.includes("deny");
  }
  function interceptSubagentApproval(line: string): boolean {
    let message: any;
    try { message = JSON.parse(line); } catch { return false; }
    if (!options.replyToBridge || !isSubagentApprovalForDisabledThread(message)) return false;
    if (!message.params.payload.availableDecisions.includes("deny")) {
      if (!usesRestrictedFullAccess(message.params.threadId)) return false;
      options.replyToBridge(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "Native subagents are disabled for this thread." } }));
      return true;
    }
    options.replyToBridge(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { decision: "deny", grantedPermissions: null } }));
    return true;
  }
  return { rememberAndTransformRequest, isSubagentsDisabled, usesRestrictedFullAccess, isSubagentApprovalForDisabledThread, isBlockedSubagentApproval, interceptSubagentApproval, clearThread, snapshotSubagentThread };
}

const defaultController = createSubagentController({ replyToBridge: line => queueMicrotask(() => experimental_acpProviderBridge.handleLine(line)) });
export const transformSubagentRequest = defaultController.rememberAndTransformRequest;
export const isSubagentsDisabled = defaultController.isSubagentsDisabled;
export const usesRestrictedFullAccess = defaultController.usesRestrictedFullAccess;
export const snapshotSubagentThread = defaultController.snapshotSubagentThread;
export const isSubagentApprovalForDisabledThread = defaultController.isSubagentApprovalForDisabledThread;
export const interceptSubagentApproval = defaultController.interceptSubagentApproval;
