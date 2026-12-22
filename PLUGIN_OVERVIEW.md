## From plan to code in one BB thread

Bring your Antigravity models into BB with the CLI sign-in you already use. Start in **Plan** to work through an approach, then switch to **Build** to implement it. While Antigravity works, follow background commands and agents in the sidebar and review requests that need your approval.

Working near a limit? Check usage by model group and see when your quota resets, right in BB, when the CLI reports it. If you reach the limit, select **Continue** or **Resend** on the stopped turn. If the quota resets within 6 hours, BB can continue the turn for you.

Install **Antigravity Provider**, then select **Antigravity CLI** when you start a thread. [Set up the CLI and sign in](https://github.com/ols-md/bb-plugin-antigravity#getting-started)

## Models and reasoning

The model picker uses the choices available to your Antigravity account and CLI version. Examples include Gemini 4 Hydrogen, Orchestrator with a Neon, Carbon, or Argon planner, Claude Opus 5.5, and Claude Sonnet 5.5. The reasoning options depend on the model and plugin version. [Antigravity model guide](https://antigravity.google/docs/models)

## Work in BB

- Choose **Plan** to outline a task or **Build** to implement it. Plan mode does not enforce read-only access.
- Read replies as they arrive and see background commands and agents while they run. Tool cards can show command descriptions, exit codes, and requests to run outside the sandbox.
- View quota used and reset times by model group in the usage sidebar or **Settings → Usage limits** when the CLI reports them.
- Use the BB skills picker to find personal and workspace Antigravity skills.

## Provider settings

- **Antigravity provider** (`providerMode`) selects the provider in BB. The default is `plugin`, which shows Antigravity CLI and disables BB's built-in Antigravity provider.
- If you select `builtin`, the plugin hides Antigravity CLI and enables BB's built-in Antigravity provider.
- If you select `both`, the plugin shows Antigravity CLI. If this plugin disabled BB's built-in Antigravity provider, the plugin enables it again.
- **Enable usage reporting** lets the plugin report Antigravity quota limits and reset times. Plugin usage reporting is on by default. BB controls usage from the built-in Antigravity provider.
- In plugin settings, you can also request the CLI terminal sandbox for new threads or disable native subagents.

If you hide Antigravity CLI, active Antigravity CLI turns continue.

If you select `builtin` and **Enable usage reporting** is on, the plugin checks each host. If BB's built-in Antigravity provider does not report usage, the plugin attaches usage to it. If that provider already reports usage, the plugin adds no second entry. If the host has no built-in Antigravity provider, the plugin shows usage under **Antigravity CLI**.

## Permissions and sandbox

With **Accept edits**, the CLI applies its native editing permissions. By default, remaining ACP permission requests appear in BB for review. In this mode, the optional automatic approval setting approves requests, including commands outside the sandbox if host policy permits them. **Full access** automatically approves ACP permission requests, including requests to run commands outside the sandbox. The plugin uses the CLI's sandbox settings by default. Sandbox availability depends on the host OS and CLI version.

## Requirements

You need BB 0.51 or later, Node.js 22 or later, and the standalone Antigravity CLI with `agy acp` available on the agent host. Sign in to an eligible Antigravity account on that host, including when you run the agent remotely. Antigravity quota or charges apply. We tested this experimental provider on Windows with the CLI signed in. We expect it to work on Linux. macOS still needs validation.

See the [setup instructions](https://github.com/ols-md/bb-plugin-antigravity#getting-started) for installation and sign-in.
