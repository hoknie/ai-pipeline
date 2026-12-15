# Documentation

New to `aip`? Install it, read [how it works](getting-started/concepts.md), then start a task with the [quick start](../README.md#quick-start).

## Getting started

| Page | What it covers |
|---|---|
| [getting-started/install.md](getting-started/install.md) | installing, connecting hosts, updating, removing, common problems |
| [getting-started/concepts.md](getting-started/concepts.md) | how a run works: specialists, pipelines, groups, steps, the queue, delivery, the daemon |

## Configuring

| Page | What it covers |
|---|---|
| [configuration/README.md](configuration/README.md) | the `aip/` directory, shared and project levels, `settings.yaml`, `defaults`, the `web` section |
| [configuration/specialists.md](configuration/specialists.md) | the fields of a specialist: prompt, model, limits, skills, tools, MCP servers, queueing tasks, tags |
| [configuration/pipelines.md](configuration/pipelines.md) | steps, verdicts, returns, human review, questions, splitting a task into groups |
| [configuration/review-cycles.md](configuration/review-cycles.md) | stable findings, verified repairs, compact context, strategy recovery and protected review budgets |
| [configuration/actions.md](configuration/actions.md) | pipeline actions: commands and specialist steps around the split and the delivery, points, environment |
| [configuration/permissions.md](configuration/permissions.md) | permission levels, `claude.edit_mode`, denied commands and how to allow them |
| [configuration/delivery.md](configuration/delivery.md) | how a result reaches you: modes, safety, conflicts and the resolver, commit messages |
| [configuration/runtimes.md](configuration/runtimes.md) | which agent CLI starts and how: `runtimes`, `claude.mcp`, `claude.settings` |
| [configuration/providers.md](configuration/providers.md) | providers and roles: `providers/`, access routes, models by role, availability |
| [configuration/network.md](configuration/network.md) | the network check and the proxy for agents: `network` |
| [configuration/attachments.md](configuration/attachments.md) | local and S3 attachment storage, daemon credentials and MinIO |
| [configuration/integrations.md](configuration/integrations.md) | connections to external systems, the secret storage (keyring, headless key file), `aip integration`, the adapter template |
| [configuration/stats.md](configuration/stats.md) | usage statistics: what is recorded, exclusions, the report: `stats` |
| [configuration/improvements.md](configuration/improvements.md) | explicit improvement consent, inheritance, analysis and generation budgets, probe ceilings |
| [configuration/server.md](configuration/server.md) | server mode: one shared daemon for several people: `server` |
| [configuration/access.md](configuration/access.md) | rights in server mode: the roles `admin`, `developer`, `viewer`, `access.yaml` rules, actions, `aip access check` |
| [configuration/sso.md](configuration/sso.md) | sign-in through OpenID Connect: `server.sso.oidc`, the redirect address, Keycloak, Okta, Entra ID, Google |
| [configuration/sso-saml.md](configuration/sso-saml.md) | sign-in through SAML 2.0: `server.sso.saml`, the metadata of the service, ADFS, Okta, Entra ID, groups as attributes |

## Running work

| Page | What it covers |
|---|---|
| [usage/runs.md](usage/runs.md) | starting, following, answering, retrying and cleaning up runs; run states; artifacts |
| [verification-receipts.md](verification-receipts.md) | historical outcomes versus current evidence, protected log pages, authorization, completeness and retention |
| [usage/probes.md](usage/probes.md) | contrast probes: two variants of a pipeline on one task and base, the objective signals, the budget and the proposal |
| [usage/improvements.md](usage/improvements.md) | versioned improvement settings, saved-state reads, CLI, host MCP and reason objects |
| [usage/queue.md](usage/queue.md) | the task queue: order, parallelism, autopilot, usage limits, dependencies, pausing and freezing |
| [usage/tags.md](usage/tags.md) | tags of tasks and runs, linked tasks, the parent of a task |
| [usage/notifications.md](usage/notifications.md) | notifications in Telegram and Slack: bot setup, subscriptions, answering from the chat, delivery journal |
| [usage/webhooks.md](usage/webhooks.md) | outgoing webhooks: setup, signed events, verification, retries and switching off |
| [usage/repositories.md](usage/repositories.md) | one daemon for several repositories |
| [usage/daemon.md](usage/daemon.md) | controlling the daemon, replacing an old build, where files live |
| [usage/cli.md](usage/cli.md) | every command |

## Hosts

| Page | What it covers |
|---|---|
| [hosts/claude-code.md](hosts/claude-code.md) | connecting Claude Code; the plugin: panel, status line, notifications, commands |
| [hosts/opencode.md](hosts/opencode.md) | connecting OpenCode, tool names, troubleshooting |
| [hosts/mcp-tools.md](hosts/mcp-tools.md) | the `swarm_*` tools of hosts and specialists |

## Web panel

| Page | What it covers |
|---|---|
| [web/README.md](web/README.md) | opening and controlling the panel, security, the status strip, keyboard and look |
| [web/runs.md](web/runs.md) | the "Runs" section: filters, a run, a group, its log, answering questions |
| [web/queue.md](web/queue.md) | the "Queue" section: the task form, reordering, the queue modes |
| [web/swarm.md](web/swarm.md) | the "Swarm" section: one window with providers, roles, chains, specialists and pipelines |
| [web/config.md](web/config.md) | the "Specialists", "Chains" and "Pipeline" tabs of the swarm window |
| [web/providers.md](web/providers.md) | the "Providers" and "Roles" tabs: list, matrix, roles, the provider form and presets |
| [web/stats.md](web/stats.md) | the "Statistics" section: filters, tiles, charts, tables, clearing a project |
| [web/settings.md](web/settings.md) | the "Settings" section: shared and project forms, the group "Swarm", the system group |
| [web/http-api.md](web/http-api.md) | the HTTP API behind the panel |

## Development

| Page | What it covers |
|---|---|
| [development.md](development.md) | checking and building `aip`, the panel from source, releases |
## Observations

- [Attempt time and progress observations](attempt-observations.md)
