# Security and privacy

This is a full-trust BB provider plugin. Install only from a source you trust.

The plugin registers one provider and wraps BB's ACP bridge to map Plan/Build onto native CLI modes. It launches `agy` through the shared bridge, with fixed arguments and no shell command construction, credential parser, custom network endpoint, listener, or database. The trusted agent-host PATH selects the executable; do not place an untrusted `agy` earlier on PATH.

The plugin stores provider visibility, usage reporting, terminal sandbox, automatic approval, native subagent, and command description preferences in BB settings. Existing credentials remain managed by Antigravity. The plugin does not copy or bundle them. Prompts, workspace context, and tool results are processed by Antigravity and its service under Google's policies; BB and the CLI may retain their normal conversation records and diagnostics. Disabling CLI telemetry does not disable service processing or those records.

**Antigravity provider** (`providerMode`) defaults to `plugin`.

In `plugin` mode, the plugin uses `bb.sdk.providers.setEnabled` to disable BB's built-in Antigravity provider (`acp-antigravity`). This gives BB one Antigravity entry. Before the plugin disables the provider, it records the disable state in BB's plugin storage. In `builtin` mode, the plugin hides Antigravity CLI and enables BB's built-in Antigravity provider. In `both` mode, the plugin shows Antigravity CLI and enables the built-in provider if this plugin disabled it.

If you disable or uninstall the plugin in `plugin` mode, you can enable BB's built-in Antigravity provider in **Settings → Providers**. You can also run `bb provider enable acp-antigravity`.

**Enable usage reporting** is on by default. When BB reads plugin usage, the plugin's host process runs `agy usage --json` on the agent host. If the CLI does not support the `usage` command, the plugin runs `agy -p /usage --output-format json`. In `builtin` mode, the built-in Antigravity provider supplies the report on hosts where it has usage support.

Antigravity's normal approval checks stay enabled in Accept edits mode by default. The opt-in automatic approval setting answers ACP permission requests without manual review, including commands requesting execution outside the CLI sandbox. It preserves the selected permission mode and direct ACP filesystem restrictions and does not override a host policy denying escalation. Full access passes `--dangerously-skip-permissions` to the CLI. With native subagents enabled, Full access also permits direct ACP file writes outside the workspace. With native subagents disabled, the plugin omits the flag and sends Accept edits to the bridge. SDK 0.6.219 uses the same permission mode for direct file writes and tool approvals. In Full mode it grants tool requests before the plugin can deny a native subagent. For this reason, direct ACP writes with native subagents disabled are limited to the workspace write roots even when Full access is selected. Plan mode is a native CLI behavior, not enforced read-only access. These checks are not an operating-system sandbox. Only open trusted workspaces. Dependency and upstream bridge security remain part of this plugin's trust boundary.

Do not post credentials or raw private session logs in public issues. Report a suspected issue privately to the repository maintainer through GitHub's private security reporting on [ols-md/bb-plugin-antigravity](https://github.com/ols-md/bb-plugin-antigravity).

## Local task state

Background task tracking saves descriptions, task/thread identifiers, and output/transcript paths in `~/.bb/plugin-data/bb-plugin-antigravity/background-tasks.json` (or the directory selected by `BB_ANTIGRAVITY_TASK_STATE_DIR`). Descriptions can include command text. Records expire after three days when state is processed; this is not a timed secure-erasure guarantee. Treat this file and CLI transcripts as private runtime data, and do not attach them to public issues without reviewing and redacting them.

## Public contribution and release checks

Before committing, review `git diff --cached` and `git diff --cached --name-only`. Check for credentials, personal emails, local paths, logs, account identifiers, and conversation data. Use synthetic fixtures and a clean test workspace for screenshots. Secret scanners do not detect all personal information. Ignoring a file does not remove it from Git history once tracked.

Use your GitHub-provided `noreply` commit email if you want email privacy, and verify it with `git var GIT_AUTHOR_IDENT` before committing. Never put credentials in issues, PR descriptions, workflow files, or agent instructions.

Pull requests run typechecks, tests, a dependency audit, and a redacted Gitleaks history scan on GitHub-hosted runners. They do not run signed-in CLI smoke tests. Keep workflow permissions read-only, pin Actions to full commit hashes, and never run untrusted PR code with secrets or on a personal/self-hosted runner. Keep secret scanning, push protection, and private vulnerability reporting enabled in repository settings.

Before releasing, build and inspect `npm pack --dry-run` and review screenshots. Confirm the package excludes source maps, environment files, runtime state, and private diagnostics. Run signed-in smoke tests separately on a trusted machine.

If a credential is exposed, revoke or rotate it immediately, then remove it and assess history cleanup. Deleting a file or rewriting history does not revoke the credential or remove existing copies.
