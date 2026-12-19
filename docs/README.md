# Using aip

[Run your first task](../README.md#quick-start) · [Install or update](getting-started/install.md) ·
[How it works](getting-started/concepts.md)

## What do you need to do?

| I want to… | Terminal | Web panel |
| --- | --- | --- |
| See what an agent is doing | [Watch a run](usage/runs.md) | [Runs](web/runs.md) |
| Unblock a task | [Answer](usage/runs.md#answering-a-specialist) or [retry](usage/runs.md#retrying) | [Questions](web/runs.md#questions) |
| Schedule work | [Queue](usage/queue.md) and [dependencies](usage/queue.md#dependencies) | [Queue controls](web/queue.md) |
| Get the changes | [Apply a result](usage/runs.md#getting-the-result) | [Delivery options](configuration/delivery.md) |
| Understand cost | [Usage settings](configuration/stats.md) | [Statistics](web/stats.md) |

## Configure a project

Start with [where settings live](configuration/README.md). Choose
[a runtime](configuration/runtimes.md) and [a provider](configuration/providers.md),
then assign [specialists](configuration/specialists.md) to [pipeline steps](configuration/pipelines.md).

- **Control access** — [Permissions](configuration/permissions.md), [network and proxy](configuration/network.md), [attachment storage](configuration/attachments.md)
- **Check work** — [Review and QA](configuration/review-cycles.md), [sequential units and budgets](configuration/managed-implementation.md), [verification receipts](verification-receipts.md), [automated actions](configuration/actions.md)
- **Organize work** — [Repositories](usage/repositories.md), [tags](usage/tags.md), [notifications](usage/notifications.md)

## Reference

| Area | Guides |
| --- | --- |
| Local tools | [CLI](usage/cli.md) · [Daemon](usage/daemon.md) · [Web panel](web/README.md) |
| Panel setup | [Settings](web/settings.md) · [Swarm](web/swarm.md) · [Pipeline editor](web/config.md) · [Provider editor](web/providers.md) |
| Agent hosts | [Claude Code](hosts/claude-code.md) · [OpenCode](hosts/opencode.md) · [MCP tools](hosts/mcp-tools.md) |
| Automation | [Integrations](configuration/integrations.md) · [Webhooks](usage/webhooks.md) · [HTTP API](web/http-api.md) |
| Team administration | [Server](configuration/server.md) · [Access policies](configuration/access.md) · [OpenID Connect](configuration/sso.md) · [SAML](configuration/sso-saml.md) |
| Diagnostics | [Attempt timeline](attempt-observations.md) · [Probes](usage/probes.md) · [Improvements](usage/improvements.md) · [Improvement policy](configuration/improvements.md) |
| Contributing | [Build, test and release](development.md) |
