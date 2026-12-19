# Configure aip

Run `aip init` in a repository for project settings or `aip init --shared`
for personal defaults. Edit the files or use the [web panel](../web/settings.md).
Run `aip config check` before starting a task.

- **Choose an agent** — [Runtimes](runtimes.md), [specialists](specialists.md), [permissions](permissions.md) and [MCP servers](specialists.md#mcp-servers)
- **Plan the steps** — [Pipelines](pipelines.md), [actions](actions.md#points) and [delivery](delivery.md)
- **Set limits** — [Concurrent agents](#max), [queue and pools](#queue), [workspace](#workspace) and [working copy changes](#outside_changes)
- **Configure the host** — [Web panel](#web), [network](network.md), [attachments](attachments.md), [stats](stats.md), [server](server.md) and [access](access.md)

## Where the configuration lives

Shared files live in `$XDG_CONFIG_HOME/aip/` (default `~/.config/aip/`).
Project files live in `aip/` at the repository root. Both use this layout.

```
aip/
  settings.yaml          # max, delivery, workspace, defaults …
  specialists/
    coder.yaml           # the coder specialist
    reviewer.yaml        # the reviewer specialist
  pipelines/
    feature.yaml         # the feature pipeline
  actions/
    lint.yaml            # the lint action
```

## File rules

Use one file per specialist or pipeline. The filename supplies the ID
(`coder.yaml` → `coder`). IDs must match `^[a-z][a-z0-9-]{0,31}$`.
Put fields such as `prompt` or `steps` directly at the top level.

aip reads `settings.yaml` and direct YAML files in `specialists/` and `pipelines/`,
including symlinked files. Hidden files and subdirectories are skipped.
Both `.yaml` and `.yml` work. Duplicate names across extensions and unknown keys
fail validation. At least one configuration file must exist.

## How the levels merge

**A project specialist replaces the whole shared specialist.** If you edit a
shared prompt and see no change, check for a project file with the same name.

| Setting | Project behavior |
| --- | --- |
| Specialists, pipelines, actions, `mcp_servers` | Replace each matching entry by name |
| `stages` | Replace each matching point |
| `max`, `workspace_dir`, `outside_changes` | Replace the whole value |
| `defaults`, `claude`, `delivery`, `workspace`, `naming` | Override individual fields |
| `web`, `runtimes`, `network`, `attachments`, `stats`, `queue` | Shared only. Project entries fail validation. |

## Checking the configuration

`aip config check` runs without the daemon. It lists errors by file and field.
On success it shows files in merge order and the detected agent CLI versions.

A run keeps a snapshot of the configuration from the moment it starts, so editing the files does not affect it. Two exceptions are [refreshed permissions](permissions.md#refreshing-permissions) and a [retry with the current configuration](../usage/runs.md#retry-with-the-current-configuration).

## `settings.yaml`

```yaml
max: 3                    # specialists running at once in the repository, 1..32
workspace_dir: .aip       # worktrees and logs: relative to the repository root, or an absolute path
outside_changes: warn     # warn | stop | off
workspace: { ... }
naming: { ... }
web: { ... }              # shared directory only
queue: { ... }            # shared directory only
runtimes: { ... }         # shared directory only
network: { ... }          # shared directory only
attachments: { ... }      # shared directory only
stats: { ... }            # shared directory only
server: { ... }           # shared directory only
claude:
  edit_mode: allowlist    # allowlist | accept_edits | auto
  mcp: isolated           # isolated | inherit
  settings: isolated      # isolated | inherit
delivery: { ... }
mcp_servers: { ... }      # MCP servers for specialists, see specialists.md
stages: { ... }           # actions shared by the pipelines, see actions.md
defaults: { ... }
```

See [file locations](../usage/daemon.md#where-files-live) for `workspace_dir`
and [runtime overrides](runtimes.md#runtime-overrides) for per-CLI settings.

### `max`

Limits concurrent specialists per repository in project mode. The most
recently created run supplies the limit. You can also cap [one specialist](specialists.md#limits).
Use [`parallel`](../usage/queue.md#running-the-queue) to limit concurrent runs.

### `queue`

Set this in shared settings. **Changing scope pauses every queue.** Active runs continue.

```yaml
queue:
  scope: project    # project | global
  max: 5            # agent attempts running at once on the machine, 1..32, in both modes
  pools:            # optional quotas by runtime and model
    claude: { max: 2, members: [claude] }
    mix: { max: 2, members: ["opencode:google/*", "opencode:openai/*"] }
    glm: { max: 1, members: ["opencode:zai/*"] }
  default_pool: { max: 1 }   # required with pools: every attempt no pool takes
```

| Scope | Scheduling |
| --- | --- |
| `project` (default) | Each repository has its own queue and `max`. |
| `global` | One [global queue](../usage/queue.md#global-queue) orders all tasks. Repository `max` is ignored. |

`queue.max` caps concurrent agent attempts across all repositories, including
direct runs and repairs. Shell actions are excluded. Specialist limits apply in both modes.

**Optional pools** reserve capacity by runtime and model.

- Selectors are case-sensitive: `claude`, `agy`, `codex`, `kilo`, `cline`, `copilot`, `opencode` (an OpenCode agent without an explicit model) and `opencode:provider/model`, where a trailing `*` makes a prefix (`opencode:google/*`).
- A selector may be in one pool only, and selectors of different pools may not overlap. `max` is 1 to 32 and `members` is not empty. The quotas need not add up to `queue.max`.
- An attempt takes a place in the pool of the runtime and model it starts with, otherwise in `default_pool`. Give OpenCode agents an explicit `model: provider/model` to count them exactly. Without `pools` there are no quotas.
- Quotas are strict: an idle pool lends nothing to a full one, and a full pool never switches a [runtime chain](runtimes.md#runtime-chains) to another runtime: the attempt waits for its pool. A resumed attempt keeps the runtime and model of the previous one.

Lower limits let running attempts finish. Panel and API edits affect waiting
groups immediately. File edits take effect at the next scheduling event or
daemon restart. Invalid queue settings fall back to project scope, five
agents and no pools. Check errors with `aip config check`.

### `workspace`

```yaml
workspace:
  base: working_tree        # working_tree | head
  include:                  # paths that git ignores but specialists need
    - notes/
    - .plans/
```

- **`base`** is what a run starts from:
  - `working_tree` (the default) starts from a snapshot of your working tree: the last commit plus uncommitted edits, deletions and new files, except those git ignores. Specialists continue from where you stopped. The snapshot does not touch your branch, index or working tree;
  - `head` starts from the last commit, without uncommitted edits; the run warns you if there are any.
- **`include`** lists paths, relative to the repository root, that go into the run even though git ignores them, such as notes and plans you do not keep in history.
  - Specialists' edits to them are delivered together with the rest. In `commit` mode they are not part of the commit and stay uncommitted.
  - A path outside the repository or inside `workspace_dir` is an error; a missing path is skipped.

### `naming`

```yaml
naming:
  enabled: true             # let a model name the runs
  runtime: claude           # claude | opencode
  model: haiku              # a cheap model for titles
```

Right after a run starts, `aip` asks this model once in the background, with no tools and no MCP servers, to name the task. The run does not wait for the answer.

- The answer is a short title in the language of the task (up to 60 characters) and an English kebab-case name (up to 40 characters), for example "The --json flag for aip version" and `add-version-json-flag`.
- While there is no title, or if the call failed, the run is labeled with the first line of its task.
- The call is short and its tokens count toward the run's usage.
- `aip run start --title "…"` sets the title at once. The model is not called then, and the name is built by transliterating the title.

### `outside_changes`

Before and after each step, `aip` compares the content of the files that differ from `HEAD` in your main working copy (`workspace_dir` is not part of the comparison).

- `warn` (the default) shows the changed files as a warning (`Warning: files in the working copy changed during step <step name>: …`) in `aip group show` and in the [panel](../web/runs.md#a-group), and the work continues;
- `stop` stops the group in `needs_human`; continue with `aip group answer`;
- `off` skips the comparison.

The list means "changed while the step ran", not "changed by the specialist": you or another program may have changed those files. A commit that does not edit a file, a change of only its modification time, and the deliveries `aip` itself makes do not count.

### `web`

The `web` section sets the panel of the daemon. It lives in the shared `settings.yaml` only: there is one panel per daemon, and one daemon per user. A change takes effect after the daemon restarts. Errors in other fields do not prevent reading this section.

```yaml
web:
  autostart: true           # the daemon starts the web panel together with itself
  auth: token               # token | none
  port: 7341                # 1..65535
  host: 127.0.0.1           # 127.0.0.1 | localhost | ::1
  public_url: https://aip.example.com   # optional
```

- **Startup** — The daemon starts the panel by default. Set `AIP_WEB_AUTOSTART=0`
  or `false` to disable it. If the port is busy or settings are invalid, the
  daemon keeps running and logs the reason.
- **Access** — Keep `auth: token` on shared machines. With `none` every local
  user and process can control runs. Both modes listen on loopback and check
  `Host` and `Origin`.
- **Token** — The daemon reads `AIP_WEB_TOKEN` (16–128 characters from `A-Za-z0-9-_`),
  reuses the token in `web.json` or creates a random one. The private panel
  link appears in the daemon log and `web.json` (mode `0600`).
- **Address** — `host` and `port` also supply defaults for `aip web`.
  `public_url` only affects [notification links](../usage/notifications.md).
  Use HTTP or HTTPS without credentials, query or fragment. A trailing slash is removed.

See [Open the panel](../web/README.md).

## `defaults`

Values for every specialist that does not set its own.

| Field | Values | Default |
|---|---|---|
| `runtime` | [Agent CLI](runtimes.md) | `claude` |
| `permissions` | `read`, `edit`, `full` | `edit` |
| `timeout` | a duration: `90s`, `30m`, `2h` | `30m` |
| `allow_commands` | a list of command patterns | `[]` |
| `tools` | a list of runtime tools on top of the set for the permission level | `[]` |
| `mcp` | MCP servers of this specialist | none |

The fields are described in [configuration/specialists.md](specialists.md#fields) and [configuration/permissions.md](permissions.md).

## Upgrading from `swarm.yaml`

`swarm.yaml` files and `swarm.d/` directories are not read. If a level has no file in the current format and an old file sits next to it, loading fails with the path it found and the directory it expected. Lay out the configuration by hand:

| In `swarm.yaml` | In `aip/` |
|---|---|
| `swarm.max`, `workspace_dir`, `outside_changes`, `workspace`, `naming`, `web`, `runtimes`, `network`, `claude`, `delivery`, `defaults` | `aip/settings.yaml`, without the `swarm:` root |
| `swarm.specialists.<slug>` | `aip/specialists/<slug>.yaml` |
| `swarm.pipelines.<id>` | `aip/pipelines/<id>.yaml` |
| shared `~/.config/aip/swarm.yaml` | these files in `~/.config/aip/` |
