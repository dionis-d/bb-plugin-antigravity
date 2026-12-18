---
name: antigravity-cli
description: Spawn, configure, or troubleshoot Antigravity CLI (antigravity-cli) threads in BB — models, reasoning levels (low, medium, high, xhigh, max), quota/usage windows, Build/Plan work modes, permissions, and sign-in.
---

# Antigravity Provider

Threads on the `antigravity-cli` provider run the locally installed Antigravity CLI (`agy acp --disable-telemetry`) through BB's shared ACP bridge.

## Models and reasoning levels

`antigravity-cli` discovers models and per-model reasoning efforts from the signed-in CLI (`low`, `medium`, `high`, `xhigh`, `max`, depending on the model). Fixed-effort models (such as `gpt-oss-120b-medium`) report `supportedReasoningEfforts: []`.

- Plain `bb provider models antigravity-cli` prints only the model table and `sessionOptions` (`mode`), omitting reasoning levels. Always pass `--json` when inspecting reasoning support:

```sh
bb provider models antigravity-cli --environment "$BB_ENVIRONMENT_ID" --json
```

- If a model reports `reasoningDiscovery: "unknown"`, probe that model explicitly:

```sh
bb provider models antigravity-cli --environment "$BB_ENVIRONMENT_ID" --selected-model <model-id> --json
```

- Pass reasoning level with `--reasoning-level` (not `--option`):

```sh
bb thread spawn --project "$BB_PROJECT_ID" --provider antigravity-cli --model gemini-4-argon --reasoning-level medium --prompt "..."
```

## Work modes and permissions

Work mode and permissions are separate controls:

- **Work mode (`--option mode=<accept-edits|plan>`)**:
  - `accept-edits` (**Build**, default): implement the task under the active permission policy.
  - `plan` (**Plan**): research and plan before implementation (behavioral mode, not enforced read-only access).
- **Permission mode (`--permission-mode <accept-edits|full>`)**:
  - `accept-edits`: workspace edits run with native Accept edits behavior; remaining ACP permission requests surface in BB unless automatic approval is enabled.
  - `full`: auto-approves ACP permission requests, including requests to run outside the CLI terminal sandbox.
  - `auto` is not supported by the shared ACP bridge.

## Requirements and settings

- `agy` must be installed on the target host, on `PATH` or in the standard installer location (`agy --version`, `agy acp --help`).
- Sign in on the target host with `agy acp --login`.
- Plugin settings (**Settings → Installed plugins → Antigravity Provider**):
  - **Antigravity provider** (`providerMode`) selects the provider in BB.
    - `plugin` (default) shows Antigravity CLI and disables BB's built-in Antigravity provider.
    - `builtin` hides Antigravity CLI and enables BB's built-in Antigravity provider.
    - `both` shows Antigravity CLI. If the plugin disabled BB's built-in Antigravity provider, the plugin enables it again.
  - **Enable usage reporting** (`usageEnabled`, default `true`) shows Antigravity quota limits and reset times in BB.
  - `sandbox` (default `false`): pass `--sandbox` when starting new threads (when `false`, inherits CLI settings).
  - `autoApprove` (default `false`): automatically answer ACP permission requests in Accept edits mode on new turns, including requests to run outside the CLI sandbox. It preserves the selected permission mode and direct ACP filesystem restrictions; host policy denying escalation still applies. Full access already auto-approves requests.
  - `subagentsDisabled` (default `false`): prevent Antigravity CLI from using its native subagent tools (`invoke_subagent`, `define_subagent`, `manage_subagents`, `send_message`) so agents delegate subtasks via BB child threads (`bb thread spawn --parent-self`), and automatically deny native subagent approval requests.
  - `commandDescriptionsEnabled` (default `true`): show Antigravity's `toolSummary` description on command execution cards.

## Usage and quota limits

BB's ACP bridge runs `agy usage --json` on the agent host to get quota limits by model group. The plugin shortens the labels and can read quota data that the bridge does not recognize. If the CLI does not support the `usage` command, the plugin runs `agy -p /usage --output-format json`. Quota window labels include `Gemini 7d`, `Gemini 5h`, `Claude/GPT 7d`, `Claude/GPT 5h`, and `Argon 7d`.

BB discovers usage through the `provider-usage.v1` RPC source. In `plugin` or `both` mode, the source reads usage through `provider/usage`. In `builtin` mode, the source uses the `readUsage` host RPC.

If you select `builtin` and **Enable usage reporting** is on, the plugin checks each host. If BB's built-in Antigravity provider (`acp-antigravity`) does not report usage, the plugin attaches usage to it. If that provider already reports usage, the plugin adds no second entry. If the host has no built-in Antigravity provider, the plugin shows usage under **Antigravity CLI**.

- Inspect live quota from the CLI or BB:

```sh
bb settings usage --refresh --json
```

## Limits

- Run `bb thread compact` on an idle thread with conversation history. The plugin checks the session transcript for a new checkpoint.
- To continue a conversation in a separate thread, fork at the last completed turn. If the CLI does not advertise `session/fork`, the bridge rejects the request. Direct ACP also rejects a request for an earlier checkpoint.
- Check the fork's permission settings before starting work. For example, to review ACP permission requests in BB, select **Accept edits** and leave **Automatically approve ACP permission requests** off. The host policy for escalation still applies.
- Rewind and native thread archive/rename are not supported.
- Native skills are indexed from workspace `.agents/skills` and `.agent/skills`, including project ancestors, enabled CLI plugins, and user `~/.agents/skills`, `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`, and `~/.gemini/config/skills`.
