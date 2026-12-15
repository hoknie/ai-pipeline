# Daemon

The daemon owns all state and runs the agents. It starts automatically on the first request of any `aip` command, of `aip mcp` or of the panel, so you rarely touch it. One daemon serves all [repositories](repositories.md) of a user.

## Controlling the daemon

```sh
aip daemon start          # does nothing if it runs
aip daemon stop [--force] [--web]
aip daemon restart [--force] [--web]
aip daemon status [--json]
```

- `stop` and `restart` refuse with code 1 while agents work or a merge runs. `--force` stops the daemon together with its agents, and their steps become `failed` with the reason `interrupted` at the next start.
- `status` starts and stops nothing. It exits with code 3 when no daemon runs.
- Bare `aip daemon` runs the daemon in the foreground.

### The panel and the daemon

The daemon serves the [web panel](../web/README.md), so stopping it needs a decision about the panel.

- `restart --web` also raises the panel of the new daemon, even with `web.autostart: false`, and prints `aip web: <url>`. If the panel cannot start (a busy port, an error in the `web` section), the reason goes to stderr, the exit code is 1 and the daemon keeps running.
- `stop --web` stops the daemon and keeps serving the panel in this process, at its address and with its token. This stand-in never starts the daemon by itself.
- Once a daemon runs again ("Start daemon" in the panel, `aip daemon start` or any other `aip` command), the stand-in hands the panel back to it with the token and exits. `aip web stop` stops the stand-in.

## Experimental feature flags

Experiments opt in through the daemon's environment: `EXPERIMENTAL_<NAME>`.
Names are case-sensitive and must match `^[A-Z][A-Z0-9_]*$` (for example,
`PREVIEW` or `FAST_V2`). Only `1` and `true` enable a flag; surrounding whitespace
and the value's letter case are ignored. Missing variables, empty values, `0`,
`false`, invalid names and all other values leave the experiment disabled without
preventing startup.

To opt in to the built-in Improvements experiment, start a new daemon with:

```sh
EXPERIMENTAL_IMPROVEMENTS=1 aip daemon restart
```

This sets the environment of the newly started daemon, not just a client connected
to an existing daemon. Restart refuses while agents or a merge are working; wait
for them to finish rather than forcing a stop. One snapshot applies to every
repository and task served by that daemon until its next start. Changing a
client's environment does not switch flags in an already running daemon.

To roll back, remove the variable from the daemon's launch environment (including
any shell exports or service configuration) and run `aip daemon restart` again.
Alternatively, explicitly disable it for that launch:

```sh
EXPERIMENTAL_IMPROVEMENTS=0 aip daemon restart
```

Without this flag, Improvements operations and history are unavailable to every
client, its panel entry points disappear, and discovery, generation recovery and
automatic probes do not resume. Stored history, reservations and policy are kept.
Ordinary tasks and manual contrast probes remain available. With the flag enabled,
the [global and project policy consents](../configuration/improvements.md) and all
existing permissions and budgets still apply; the flag alone permits no spending.

After an upgrade, previously configured projects also require this opt-in. Put the
variable in the daemon's persistent launch environment if you want subsequent
automatic daemon starts to retain it. No database migration or rebuild is needed
to switch it. Other experimental names have no effect unless a feature consumes them.

## Replacing an old build

The daemon and its clients (the CLI, `aip mcp`, `aip web`) compare builds. A build is the version of `aip` together with its code, so a rebuild without a version bump is a different build.

- If the daemon is older than the client and nothing is working or merging, the client stops it and starts a daemon of its own build. Runs, queues and answers are kept in the database.
- If agents are working, the daemon keeps going and the client writes a warning to stderr. The next `aip` command after the agents finish restarts the daemon. To replace it at once, run `aip daemon restart --force`, which stops running agents.
- `aip web` checks the daemon every 30 seconds and shows the warning as a banner above the page.
- If the daemon is newer than the client, the daemon is left alone and the client asks you to restart itself.

## Where files live

| Path | What it holds |
|---|---|
| `~/.config/aip/` (or `$XDG_CONFIG_HOME/aip/`) | The [shared configuration](../configuration/README.md#where-the-configuration-lives): `settings.yaml`, `specialists/`, `pipelines/` |
| `aip/` in a repository | The project configuration, which takes precedence |
| `<repository>/.aip/` | The group worktrees and step logs. The directory is added to `.git/info/exclude`; set another location with `workspace_dir` |
| `~/.local/state/aip/` (or `$XDG_STATE_HOME/aip/`) | The state directory: the database, the socket, the daemon log, `web.json`, `artifacts/`, `patches/` |
