# Provider capabilities

Verified against Antigravity CLI 1.5.1 and BB SDK 0.6.109 on Windows. A terminal CLI feature does not imply that the same feature is exposed through ACP.

## Linux

We expect the plugin to work on Linux. Ubuntu CI passed for [PR #52](https://github.com/ols-md/bb-plugin-antigravity/pull/52). In a local Alpine Linux 3.24.4 x86_64 Docker container with Node.js 24.22.3, the typecheck and 153 tests passed, including five compaction tests. The suite skipped four Windows-only tests.

The contributor in issue #29 reported tests on Unraid with Node.js 26 and Antigravity CLI 1.5.14. The tests used real BB threads and covered the fork's ACP proxy, conversation forking, and compaction. [Contributor's test report](https://github.com/mturilin/bb-plugin-antigravity/commit/3323a3a40445e58d62a70a24ca242e4e3fdcfd4c)

In an earlier Alpine test, a simulated `agy` also passed CLI discovery, version diagnostics, usage reporting, mode switching, and bridge turn, approval, and session resume checks.

A signed-in Linux test of the plugin from this repository is still pending. For that test, record the OS, Node.js, BB, and `agy` versions. Check live turns, session resume, and tool approvals.

## Features

**Latest-turn forks.** BB can show **Fork into new thread** on a host with an older CLI. When you fork, the ACP bridge starts the CLI on that host and checks its initialize response. If the CLI omits `session/fork`, the fork fails. After a CLI upgrade or downgrade, the next fork uses the new response. [ACP handshake and fork check](https://github.com/get-bb/bb/blob/54a959fe183daecb4c3c6726efdf62c78bcbb31a/packages/provider-bridge-acp/src/bridge/bridge.ts#L2744-L2765)

SDK 0.6.219 and 0.6.245 declare fork support once per provider. The Fork menu reads that declaration. The server checks the same provider ID for `bb thread fork` before it resolves the source environment. The bridge can narrow support during dispatch. Its response cannot change the menu for one host or thread. [SDK 0.6.219 Fork menu](https://github.com/get-bb/bb/blob/4a18c2aa5f0092ea1baeb7f3571359a992f16bc3/apps/app/src/core-contributions/message-actions.ts#L73-L85) · [SDK 0.6.245 Fork menu](https://github.com/get-bb/bb/blob/54a959fe183daecb4c3c6726efdf62c78bcbb31a/apps/app/src/core-contributions/message-actions.ts#L73-L85) · [Server fork request](https://github.com/get-bb/bb/blob/54a959fe183daecb4c3c6726efdf62c78bcbb31a/apps/server/src/services/threads/thread-fork.ts#L33-L43) · [Bridge dispatch](https://github.com/get-bb/bb/blob/54a959fe183daecb4c3c6726efdf62c78bcbb31a/packages/agent-runtime/src/bridge-protocol-adapter.ts#L341-L354)

BB's built-in ACP provider probes the host when a thread runs. It stores a negative result under the agent ID and registers the provider again. Applying that result here would also hide Fork on hosts with a newer CLI. This plugin keeps the shared `tip` declaration. [Built-in probe and registration](https://github.com/get-bb/bb/blob/54a959fe183daecb4c3c6726efdf62c78bcbb31a/plugins/provider-acp/server.ts#L151-L184)

| Feature | Current integration |
| --- | --- |
| Streaming, tools, approvals | Shared BB ACP bridge + custom `antigravity` ACP dialect |
| Background commands & agents | Live BB `backgroundTask` composer banner and sidebar indicator for backgrounded `run_command`, `schedule`, and `invoke_subagent` tasks, with settlement via `manage_task`, `manage_subagents`, completion notifications, and transcript tailing. BB keeps the turn open while the CLI waits for a command. Daemons and schedules can outlive the turn. A CLI wakeup ends the wait for tasks without a completion watcher, including native subagents. A missing notification can delay completion for up to five minutes. If the CLI is still replying at that point, BB waits for the reply to finish. The bridge integration tests cover SDK 0.6.178. |
| Subagent delegation control | Optional `subagentsDisabled` setting instructs agents to delegate via BB (`bb thread spawn --parent-self`) and blocks native subagent tool approvals |
| Command & tool presentation | Displays `toolSummary` descriptions (`commandDescriptionsEnabled`), clean command output and exit codes, destructive **Outside of sandbox** badges (`BypassSandbox`), and native delegation cards |
| Session instructions | BB appends instructions to the CLI system prompt when the CLI advertises support. Older agents use the bridge fallback. |
| Service tiers | Default and Fast selections use the shared bridge. Fast requires a model and CLI that expose that option. |
| Model and reasoning choices | Discovered from CLI; account dependent |
| Plan/Build | One Mode selector, mapped to native Plan/Accept edits; duplicate Plan action removed |
| Accept edits / Full access | Shared bridge permission policy |
| CLI terminal sandbox | Inherits settings; optional request-sandbox flag for new threads |
| Native skills in BB picker | Declared workspace and personal skill directories |
| Separate child sessions | Distinct ACP session IDs verified; actual concurrent agent work not tested |
| Existing session load | Native session/load verified; full BB restart recovery not tested |
| Session fork | Fork from the latest completed turn when the source host's CLI advertises `session/fork`. Earlier-turn forks and rewind require additional ACP support. |
| Manual compaction | Run `/compact` after a conversation turn. The bridge checks the local CLI transcript for a new system checkpoint before it reports success. Verified with CLI 1.5.18 on Windows. |
| Subscription quota/usage | Supported via `agy -p "/usage" --output-format json` and `provider-usage.v1` |
| Native archive/rename | Disabled: bridge does not implement these operations |
| BB Auto permission profile | Unsupported by the shared ACP bridge |
| Native plugin-provided skills | Enabled project and personal CLI plugins appear in the BB skills picker |

For example, after turn 5, a direct ACP fork includes turns 1 through 5. With BB's Codex or Claude Code provider, you can also fork at a saved conversation checkpoint for turn 2 and continue from there. The checkpoint selects the conversation history. Restoring files requires a separate workspace operation.

The [bridge fixture](../tests/bridge-fixture.mjs) uses a simulated CLI. It checks the new session ID and the errors for a checkpoint request and a CLI without `session/fork`.

The sandbox flag may have no effect on an unsupported OS. Full access can approve requests to run outside the sandbox. Native skills are discovered according to the [CLI skill locations](https://antigravity.google/docs/skills); [ACP documentation](https://antigravity.google/docs/ide/extensions/acp/) describes the supported session operations.

Run `node scripts/smoke.mjs --capabilities --features --modes` for a no-prompt protocol check in a temporary workspace. This prints capability flags, verifies separate session IDs, reloads a session, and tests native Plan/Build transitions. It refuses incoming tool requests. It does not test actual parallel model execution or filesystem containment.

The permission picker uses BB's fixed Accept edits / Full access profiles. CLI Default (ask before edits) is not exposed separately. Supporting it as a third BB permission profile requires a BB SDK/core extension; it is not equivalent to Auto.
