# aip

`aip` orchestrates AI agents working on your git repositories. Define specialists (planner, coder, reviewer, QA…) and pipelines, and the daemon runs each group of work in an isolated git worktree. Follow the work, answer questions and receive the result from the terminal, Claude Code, OpenCode or a web panel.

Run it locally for yourself, or use [server mode](docs/configuration/server.md) to share a daemon with a team through the panel, remote CLI and MCP.

## What it does

- **Specialists and pipelines** — agents with their own prompt, model and permissions, chained into steps with review loops and human checkpoints. → [docs/configuration/specialists.md](docs/configuration/specialists.md), [docs/configuration/pipelines.md](docs/configuration/pipelines.md)
- **Runtimes, providers and roles** — run specialists through Claude Code, OpenCode or Antigravity CLI, choose models by role and use runtime chains for fallback or provider selection. Codex, Kilo, Cline and Copilot runtimes are experimental. → [docs/configuration/runtimes.md](docs/configuration/runtimes.md), [docs/configuration/providers.md](docs/configuration/providers.md)
- **Isolated runs** — every group of work has its own worktree. Your branch, index and working tree stay untouched while the swarm works. → [docs/getting-started/concepts.md](docs/getting-started/concepts.md), [docs/usage/runs.md](docs/usage/runs.md)
- **Delivery** — the result reaches you as uncommitted changes, one commit or a branch, merged with your own edits; a specialist can resolve conflicts. → [docs/configuration/delivery.md](docs/configuration/delivery.md)
- **Task queue** — tasks run one after another or in parallel, with attachments, tags, dependencies, an autopilot and waiting out usage limits. → [docs/usage/queue.md](docs/usage/queue.md), [docs/usage/tags.md](docs/usage/tags.md)
- **Permissions** — levels per specialist, an allowlist of commands, and hints for what was denied. → [docs/configuration/permissions.md](docs/configuration/permissions.md)
- **Claude Code and OpenCode** — MCP tools in both hosts, and a panel, status line and commands in Claude Code. → [docs/hosts/claude-code.md](docs/hosts/claude-code.md), [docs/hosts/opencode.md](docs/hosts/opencode.md), [docs/hosts/mcp-tools.md](docs/hosts/mcp-tools.md)
- **Web panel and statistics** — follow runs, answer specialists, manage the queue, edit the swarm and settings, and inspect token usage and time by project, specialist and model. → [docs/web/README.md](docs/web/README.md), [docs/web/stats.md](docs/web/stats.md)
- **Integrations and notifications** — connect external services, receive Telegram or Slack notifications, answer from chat and send signed outgoing webhooks. → [docs/configuration/integrations.md](docs/configuration/integrations.md), [docs/usage/notifications.md](docs/usage/notifications.md), [docs/usage/webhooks.md](docs/usage/webhooks.md)
- **Team access** — server mode adds user accounts, personal tokens, an audit journal, access policies and OpenID Connect or SAML sign-in. → [docs/configuration/server.md](docs/configuration/server.md), [docs/configuration/access.md](docs/configuration/access.md), [docs/configuration/sso.md](docs/configuration/sso.md), [docs/configuration/sso-saml.md](docs/configuration/sso-saml.md)
- **Many repositories** — one daemon serves all of them, each with its own configuration and queue. → [docs/usage/repositories.md](docs/usage/repositories.md)

## Requirements

- Node.js 24 or newer, npm and git 2.20 or newer;
- an installed, authenticated agent CLI for the runtime you choose. The starter configuration uses `claude` (Claude Code); other runtimes and custom executable paths are described in [runtimes](docs/configuration/runtimes.md).

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/hoknie/ai-pipeline/main/scripts/install.sh | sh
# or, without the script:
npx @hoknie/aip@latest setup
```

This installs the `aip` command and connects it to Claude Code and OpenCode when those hosts are installed. It does not install an agent CLI or enable runtimes. Details, options, update and removal: [docs/getting-started/install.md](docs/getting-started/install.md).

## Quick start

1. In your repository, create a starter configuration:

   ```sh
   aip init
   ```

   It writes `aip/settings.yaml`, a planner, coder and reviewer, and a pipeline. Settings first:

   ```yaml
    max: 2
    defaults:
      runtime: claude
      allow_commands: ["npm test*"]
   ```

   The pipeline `aip/pipelines/feature.yaml`: plan testable slices, implement them, then review with a bounded recovery loop.

   ```yaml
   steps:
     - { id: plan, specialist: planner }
     - { id: code, specialist: coder }
     - id: review
       specialist: reviewer
       on_reject:
         goto: code
         max_rounds: 5
         review:
           protocol: cases
           stagnant_rounds: 2
           recovery_step: plan
           required_checks: [] # set your project's mandatory gate commands
   ```

   Two revisions without verified progress request one revised strategy. Exhausted
   budgets stay with a person. See [bounded review cycles](docs/configuration/review-cycles.md)
   for finding IDs, repair evidence and an optional stronger implementation specialist.

2. Enable the runtime in the shared settings (`~/.config/aip/settings.yaml`, or `$XDG_CONFIG_HOME/aip/settings.yaml`): set `runtimes.claude.enabled: true`. You can also switch it on in the panel under Settings → Runtimes → Claude Code → Enabled. Runtimes are off until enabled.

   If you choose another runtime, enable it and change `defaults.runtime` in the project's `aip/settings.yaml`. Configure your project's allowed commands and the pipeline's `required_checks` before asking specialists to run its checks.

3. Check the setup, start a task and watch it:

   ```sh
   aip config check
   aip run start feature --task "Add a login form"
    aip run watch
    ```

   To follow and control the work in a browser:

   ```sh
   aip web --open
   ```

4. With the default local delivery settings, a finished run puts its changes in your working tree as uncommitted changes:

   ```sh
    git diff        # review and commit it yourself
    ```

   Delivery can instead create a commit or a result branch, with optional remote push. See [delivery modes and conflict handling](docs/configuration/delivery.md).

Next: [how aip works](docs/getting-started/concepts.md) and [running tasks](docs/usage/runs.md).

## Documentation

- [docs/](docs/README.md) — guides for every feature, the configuration and command reference, and development.
- `aip <command> --help` — the options of a command.
- [CHANGELOG.md](CHANGELOG.md) — what changed in each version.
- [Development](docs/development.md) — build from source and run the checks (`npm ci`, `npm run check`, `npm run build`).
