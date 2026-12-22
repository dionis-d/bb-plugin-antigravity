<p align="center">
  <img src="assets/icon.svg" width="72" height="72" alt="Antigravity plugin icon">
</p>

<h1 align="center">Antigravity Provider for BB</h1>

[![Latest GitHub release](https://img.shields.io/github/v/release/ols-md/bb-plugin-antigravity?logo=github)](https://github.com/ols-md/bb-plugin-antigravity/releases/latest)
[![Public repository checks on main](https://github.com/ols-md/bb-plugin-antigravity/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/ols-md/bb-plugin-antigravity/actions/workflows/checks.yml)
[![MIT license](https://img.shields.io/github/license/ols-md/bb-plugin-antigravity)](LICENSE)

**Take a task from plan to code with Google Antigravity in BB.** Use your existing CLI sign-in, choose a model, and switch from Plan to Build when you're ready. As the work runs, you can see which commands are still active and which ones need your approval.

**[Install Antigravity Provider from the BB marketplace](https://getbb.app/marketplace/antigravity-cli)** | [Set up the CLI](#getting-started)

- **Choose how to tackle each task.** Pick a model and reasoning level from the options your account offers.
- **Follow long-running work.** Track background commands and agents in the sidebar. When a command needs approval, review the request in BB.
- **See when your quota resets.** Check usage and reset times by model group when the CLI reports them.
- **Continue after a quota limit.** BB can continue the turn after the quota resets, or you can continue it yourself. [Quota limits](#quota-limits)

## Preview

![Antigravity CLI in BB showing the model picker and reasoning levels, quota used and reset times by model group, and provider settings for visibility, automatic approvals, terminal sandboxing, subagents, and command descriptions.](assets/screenshots/marketplace-overview.png)

The preview shows example settings. Available models and reasoning levels can depend on your Antigravity account, CLI version, and plugin version. [View the preview at full size](assets/screenshots/marketplace-overview.png?raw=true)

## Comparison with BB's built-in Antigravity provider

Both providers use the same installed Antigravity CLI and sign-in. This plugin extends [BB's ACP bridge](docs/FEATURES.md#how-the-plugin-extends-bb). The table compares BB 0.51.0 with this checkout. Later versions of BB also support quota reporting and latest-turn forks. A check (✅) means the provider includes the feature. A cross (❌) means it does not include it on its own.

| Capability | Antigravity (built into BB 0.51.0) | Antigravity CLI (this checkout) |
| --- | :---: | :---: |
| Ships with BB | ✅ | ❌ |
| Shows subscription quota and reset times in BB | ❌ | ✅ |
| Offers a retry when the CLI reports a quota limit during a turn | ❌ (seen in BB 0.52.0) | ✅ |
| Tracks background commands and agents in the composer and sidebar | ❌ | ✅ |
| Shows Antigravity command descriptions and **Outside of sandbox** badges | ❌ | ✅ |
| Can block native subagent approvals and direct delegation to BB threads | ❌ | ✅ |
| Groups CLI work modes into one **Plan / Build** selector | ❌ | ✅ |
| Provides plugin settings for the CLI sandbox and automatic approval in Accept edits | ❌ | ✅ |
| Lists skills from `~/.gemini/antigravity-cli/skills` in the picker | ❌ | ✅ |
| Declares the `max` reasoning level for models that offer it | ❌ | ✅ |
| Verifies a transcript checkpoint after `/compact` | ❌ | ✅ |
| Forks threads from the latest turn when the CLI supports it | ❌ in 0.51.0. Added later in [get-bb/bb#9124](https://github.com/get-bb/bb/pull/9124). | ✅ |
| Streams replies, shows tool approvals, and supports `/compact` | ✅ | ✅ |
| Finds personal, project, and enabled CLI plugin skills | ✅ | ✅ |
| Sends native system instructions when the CLI supports them | ✅ | ✅ |
| Supports the CLI Full access flag | ✅ | ✅ |
| Supports Fast when the model and CLI offer it | ✅ | ✅ |

With native subagents disabled, Full access uses the bridge's workspace policy for direct ACP file writes. The plugin denies native subagent requests and automatically approves other recognized tool requests under Full access.

**Version note.** Compared with plugin v0.1.19, this checkout adds latest-turn thread forking, broader skill discovery, native system instructions, the CLI Full access flag, and service-tier selection. Both providers can now append BB instructions to the native system prompt when the CLI supports it. Fast requires a model and CLI session that offer it. [BB provider definition](https://github.com/get-bb/bb/blob/fff20fa0c690325db8268112f86238a78378ffef/plugins/provider-acp/src/known-agents.ts) | [Plugin capability details](docs/FEATURES.md)

To use BB's built-in provider, select `builtin`. On hosts without built-in usage support, leave **Enable usage reporting** on to get usage from the plugin. To compare the two providers in new threads, select `both`. [Provider settings](#settings)

## Getting started

**Experimental.** We tested the plugin on Windows with Antigravity CLI 1.5.18 signed in. We expect it to work on Linux. macOS still needs validation. [Linux test results](docs/FEATURES.md#linux)

### 1. Prepare the agent host

You need BB 0.51 or later, Node.js 22 or later, and an eligible Antigravity account. Antigravity quota and charges apply.

Install the standalone Antigravity CLI (`agy`) on the machine where the agent runs. If you use a remote agent host, install it there. Use version 1.5.0 or later for ACP. [Google's CLI installation instructions](https://antigravity.google/docs/getting-started?tab=cli)

Check the CLI version and ACP support on the agent host.

```sh
agy --version
agy acp --help
```

If you need to sign in, run this command on the agent host.

```sh
agy acp --login
```

Follow the sign-in prompts. The plugin checks `PATH` first, then the standard CLI install location (`%LOCALAPPDATA%\agy\bin\agy.exe` on Windows or `~/.local/bin/agy` on macOS and Linux).

BB uses the Antigravity login on the agent host for sessions and usage reporting.

### 2. Install the plugin

In BB, open **Plugins** from the navigation rail. In the Community marketplace, find **Antigravity Provider** and select **Install**. You can also install it from the command line.

```sh
bb plugin install antigravity-cli
```

To install from the default branch on GitHub, run this command.

```sh
bb plugin install https://github.com/ols-md/bb-plugin-antigravity
```

To install from a local checkout, run these commands in the plugin directory.

```sh
npm ci --ignore-scripts
bb plugin install .
```

Plugins run with full trust. Review BB's installation prompt. If you trust the plugin, accept the prompt. For release and marketplace information, see the [release guide](docs/RELEASE.md).

### 3. Start a thread

1. Select **Antigravity CLI** in BB's provider picker for a new thread.
2. Select an available model. If the model offers reasoning levels, select a level.
3. In the **Mode** selector, select **Build** to implement a task or **Plan** to outline it. See [Modes and permissions](#modes-and-permissions).
4. Send a prompt.

## How it works

```text
Your BB thread -> Plugin -> BB's shared ACP bridge -> agy acp -> Antigravity service
```

The plugin starts `agy acp --disable-telemetry` on the agent host. BB's shared [Agent Client Protocol (ACP)](https://agentclientprotocol.com) bridge handles streamed messages, tool updates, approval requests, and session communication. A small adapter exposes the CLI's work mode as Build or Plan in BB.

Authentication stays with the CLI. You do not enter an API key into the plugin or maintain custom-agent JSON.

## Modes and permissions

Planning and permissions are separate controls:

| Control | Choice | Behavior |
| --- | --- | --- |
| Work mode | Plan | Selects the CLI's native Plan mode. Use it to research and outline a task. |
| Work mode | Build | Implement the task using native Accept edits behavior and the selected BB permission policy. |
| Permissions | Accept edits | Uses native Accept edits behavior; remaining ACP approval requests are presented in BB unless automatic approval is enabled. |
| Permissions | Full access | The CLI starts with `--dangerously-skip-permissions`. When native subagents are disabled, BB retains the bridge approval path. |

Choose **Build** or **Plan** in the **Mode** selector. Build is the default. The CLI's combined Default / Accept edits / Plan selector is replaced by these two work modes, so editing permissions are no longer repeated there. BB's Auto permission mode is unsupported by the shared ACP bridge.

### Terminal sandbox

By default the plugin inherits the CLI's sandbox settings. Antigravity supports an OS-level terminal sandbox on supported systems. Its availability and boundaries depend on your OS, CLI version, and configuration. See [Antigravity's sandbox documentation](https://antigravity.google/docs/sandbox/?tab=cli).

**Full access does not guarantee sandbox containment.** Even with the CLI sandbox enabled, a command can request execution outside it. Full access automatically approves ACP permission requests, potentially including those escape requests. Use Accept edits with automatic approval off to retain review of requests forwarded to BB.

Plan is agent behavior, not enforced read-only access. Permission approvals and terminal sandboxing are distinct protections.

## Settings

Open **Settings → Installed plugins → Antigravity Provider**.

- **Antigravity provider** (`providerMode`) selects the provider in BB.
  - `plugin` (default) shows Antigravity CLI and disables BB's built-in Antigravity provider.
  - `builtin` hides Antigravity CLI and enables BB's built-in Antigravity provider.
  - `both` shows Antigravity CLI. If the plugin disabled BB's built-in Antigravity provider, the plugin enables it again.
- **Enable usage reporting** lets the plugin report Antigravity quota limits and reset times. Plugin usage reporting is on by default. BB controls usage from the built-in Antigravity provider.

If you hide Antigravity CLI, active Antigravity CLI turns continue.

If you select `builtin` and usage reporting is on, the usage entry depends on the providers on each host.

- If BB's built-in Antigravity provider (`acp-antigravity`) does not report usage, the plugin attaches usage to that provider.
- If BB's built-in Antigravity provider already reports usage, the plugin adds no second entry.
- If the host has no built-in Antigravity provider, the plugin shows usage under **Antigravity CLI**.

BB's installed-plugin switch disables the entire plugin.

The **Request CLI terminal sandbox** setting adds `--sandbox` for new threads. Off means inherit CLI settings, not force sandboxing off. Availability depends on the host OS.

**Automatically approve ACP permission requests** is off by default. When enabled, the plugin answers Antigravity ACP permission requests automatically in Accept edits mode, including commands requesting execution outside the CLI sandbox. It takes effect on new turns, keeps the selected BB permission mode and direct ACP filesystem restrictions, and does not override a host policy that denies permission escalation. Requests without an allow option and other interactions continue to BB. Full access already auto-approves these requests.

**Disable provider subagents** is off by default. When enabled, the plugin instructs Antigravity CLI not to use its native subagent tools (`invoke_subagent`, `define_subagent`, `manage_subagents`, `send_message`) so agents delegate work through BB threads (`bb thread spawn --parent-self`), and automatically denies native subagent approval prompts (taking precedence over automatic approval).

**Show command descriptions** is on by default. When this setting is on, the plugin trims Antigravity's `toolSummary` and the command line for comparison. If the trimmed description contains text and differs from the trimmed command line, the card shows the description as the title. In this case, if the command line is available, the card shows it as the subtitle.

If the tool sends a request to run a command outside the sandbox, the command card shows the **Outside of sandbox** badge. When **Show command descriptions** is off, the card shows this badge for these requests.

The plugin stores these boolean preferences. BB and the CLI can retain their normal conversations and diagnostics. Prompts, workspace context, and tool results are processed by Antigravity and its service. Disabling CLI telemetry does not disable service processing or conversation storage. Read [SECURITY.md](SECURITY.md) for the trust and privacy details.

## Fork a conversation

A latest-turn fork starts a separate thread with the conversation through the last completed turn. For example, after the agent proposes two designs, fork the thread. Explore one design in the original thread and the other in the fork. Each thread keeps its own later messages.

To start a **Side Chat**, wait for the current turn to finish. BB normally keeps the original thread connected. The side chat has its own session permissions.

If the settings differ or the original session can have saved permissions, the plugin uses a separate connection for the fork. The CLI must then restore the original session. You can get a new permission request even if you previously selected **Allow for session**.

The fork itself does not copy or restore workspace files. If both threads edit the same checkout, each sees the other's file changes. Use separate Git worktrees if the two designs need independent edits.

Sunny Modi (@sunnymodi21) contributed the original ACP fork support. [PR #72 changes](https://github.com/dionis-d/bb-plugin-antigravity/pull/72/changes)

## Limitations

See the [capability comparison](docs/FEATURES.md) for verified features and remaining gaps.

Use `/compact` after a conversation turn to reduce its context. BB confirms completion from the new checkpoint in the local Antigravity transcript.

Automatic CLI installation, checkpoint forking, and native thread archive/rename synchronization are not advertised. BB can show Fork on every host. A latest-turn fork succeeds only if the CLI on the source host advertises `session/fork`. [Fork availability](docs/FEATURES.md#features)

### Quota limits

When the CLI reports a quota limit, the plugin marks the turn as failed. The next step depends on the reset time.

- **BB schedules a retry.** If the CLI reports a reset within 6 hours, BB's Provider retry plugin queues a retry for shortly after the reset. To retry immediately, select **Send now** on the queued message. To cancel the retry, delete the queued message.
- **You continue the turn.** If BB does not schedule a retry, select **Continue**. If the CLI did not receive your message, the button is **Resend**.

BB retries a turn a maximum of four times. To change the 6-hour default, set **Maximum automatic wait** in the Provider retry settings.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| Antigravity CLI is missing | Enable the installed plugin. Select `plugin` or `both` in **Antigravity provider**. |
| BB's built-in Antigravity is missing | If the plugin is active, select `builtin` in **Antigravity provider**. If you disabled or uninstalled the plugin, enable BB's built-in Antigravity provider in **Settings → Providers** or run `bb provider enable acp-antigravity`. |
| `agy` cannot be found | See [Windows CLI recovery](#windows-cli-recovery). Install the standalone CLI on the agent host; the plugin also checks its standard install location. |
| Sign-in is required or expired | Run `agy acp --login` on the agent host, then retry. |
| BB reports that Antigravity profile routing was removed | Start a new Antigravity thread. The earlier conversation remains in BB. |
| Provider health reports an old CLI | Run `agy update` on the agent host. Check provider health again. |
| ACP is unavailable | Run `agy acp --help` on the agent host. |
| Model list is empty | Check CLI sign-in, connectivity, and account eligibility, then refresh providers. |
| A quota limit shows no queued retry and no **Continue** or **Resend** button | Make sure that the thread uses **Antigravity CLI** and that the plugin version is 0.1.22 or later. |
| Commands run without asking | Check automatic approval in plugin settings, BB's permission selection, and the CLI's own permission rules. Full access auto-approves ACP requests. |

When reporting an issue, include BB/CLI versions and a short reproduction. Remove tokens, account details, private paths, and conversation content from logs.

The health diagnostic uses the version reported by the selected CLI. If the version check fails or returns an unrecognized version, BB can still report the CLI as ready. The version check alone cannot confirm ACP startup, sign-in, or feature support.

### Windows CLI recovery

If PowerShell reports **`agy` is not recognized**, check the default installation:

```powershell
Test-Path "$env:LOCALAPPDATA\agy\bin\agy.exe"
```

If it returns `False`, install the standalone CLI using the [official installation instructions](https://antigravity.google/docs/getting-started?tab=cli):

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

If it returns `True`, add its directory to the current terminal's PATH and verify:

```powershell
$env:Path += ";$env:LOCALAPPDATA\agy\bin"
agy --version
agy acp --login
```

For future terminals, add `%LOCALAPPDATA%\agy\bin` to your user **Path** in Windows Environment Variables, then reopen PowerShell and restart BB. The plugin fallback also works without this PATH change.

## Development

Contributions are welcome. Choose a starting point for your change.

- **Test a signed-in session on macOS or Linux.** Install the plugin from the marketplace. Sign in to the CLI. In BB, select a model and try both Plan and Build. Remove private data from your logs. Report your OS, BB version, CLI version, and results in [GitHub Issues](https://github.com/ols-md/bb-plugin-antigravity/issues).
- **Improve CLI setup or diagnostics.** Start with [CLI discovery and health checks](cli.ts) and [CLI tests](tests/cli.test.mjs).
- **Improve Plan and Build.** Start with [mode controls](mode-controls.ts) and [mode tests](tests/mode-controls.test.mjs).
- **Improve quota reporting.** Start with [usage reporting](usage.ts) and [usage tests](tests/usage.test.mjs).

Read the [Antigravity contributor guide](.bb/skills/antigravity-contributor/SKILL.md) and the [security checks for contributions](SECURITY.md#public-contribution-and-release-checks). If you suspect a vulnerability, follow the private reporting instructions in [SECURITY.md](SECURITY.md).

### Repository checks

The test runner requires Node.js 22.18+ or Node.js 24. Run these commands from the repository root.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm audit --audit-level=low
npm pack --dry-run --ignore-scripts
```

[GitHub Actions](https://github.com/ols-md/bb-plugin-antigravity/actions/workflows/checks.yml) runs these checks on pull requests and scans Git history for secrets with Gitleaks.

### Local build and CLI smoke checks

If BB is available on your machine, build the plugin locally.

```sh
npm run build
```

If you are signed in to the Antigravity CLI on a trusted machine, run the smoke check.

```sh
npm run smoke -- --modes
```

The smoke check creates a real CLI session in a temporary workspace and verifies native Plan/Build transitions without sending a prompt. It refuses incoming tool requests. To send a small test prompt using your account (which can consume quota):

```sh
npm run smoke -- --prompt
```

To test conversation recall on a signed-in CLI, run this optional check. It sends six model prompts and uses subscription quota.

```sh
node --experimental-strip-types scripts/smoke-fork-recall.mjs
```

Before the fork, the check gives the source thread a shared code. It then gives each thread a different private code and restarts the bridge. After both threads resume, each must return the shared code and its own private code. Each must report `UNKNOWN` for the other thread's code. The check removes both test sessions.

See [review notes](docs/REVIEW.md) and the [release checklist](docs/RELEASE.md) before publishing. Published npm packages exclude source maps because they can contain local build paths.

## License

[MIT](LICENSE). This project is independent of Google and BB. Their products, services, and dependencies retain their own terms.

The plugin and provider ID is `antigravity-cli`. This is a separate community integration from the marketplace plugin named `antigravity`. Local installations using the earlier ID need to be reinstalled; existing threads retain their original provider ID.

## Native skills

BB discovers skills in workspace `.agents/skills` and legacy `.agent/skills`, including ancestor directories up to the Git root. Personal directories include `~/.agents/skills`, `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`, and `~/.gemini/config/skills`. The picker also includes skills from enabled personal and project Antigravity plugins. See [Antigravity skills](https://antigravity.google/docs/skills).

The provider uses the Antigravity mark in BB's model selector, rendered in one color to follow the theme. The plugin page uses the color mark. See [asset attribution](assets/README.md).
