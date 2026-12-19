# Settings in the web panel

Check **Where the settings are saved** before editing. **Shared** changes
personal defaults. **Project** changes the selected repository. A project
override takes precedence over later shared edits.
See [configuration precedence](../configuration/README.md#how-the-levels-merge).

## Shared groups

Use **Shared → Runtimes** to enable an agent. Select its name, set the
command and environment, then save that runtime. The overview shows the
number of variables and hides their values. You can bookmark a runtime at
`#settings/global/runtimes/<name>`.

Panel access, network, attachments, machine limits and statistics also
belong to Shared. For a repository-specific pipeline, open [Swarm](#swarm).

### Queue group

**Shared → Queue** controls scheduling scope and the machine-wide agent limit.
**Saving a scope change pauses every queue.** Running tasks continue.
Edit [quota pools](../configuration/README.md#queue) in shared `settings.yaml`.
Waiting groups identify which limit or pool blocked them.

## Project groups

Select a repository at the top. Use **General**, **Agents** or **Delivery**
to override its defaults.

- **Queue** applies [mode changes](queue.md#queue-modes) immediately. Global scheduling ignores project queue settings.
- **Tags** supports bulk deletion after confirmation. [Linked task tags](../usage/tags.md#linked-task-tags) open the originating task and stay out of tag pickers.

## Forms

**Save** writes the changed fields in the current group and preserves comments
and unrelated keys. **Discard changes** restores saved values. Clearing a
field removes its key. Use **Inherit** to remove a project override and see
the shared or built-in value.

If someone edited the file while the form was open, choose **Reload**.
Check field errors in the marked group and specialist or pipeline errors in **General**.

## MCP servers

Open **Agents → MCP servers** to edit the [server catalog](../configuration/specialists.md#mcp-servers).
Enter one argument per line. Enable **All specialists** only for a server every
agent needs. For inheritance and extra JSON settings, see [runtime overrides](../configuration/runtimes.md#runtime-overrides).

- **Secrets** — Saved values stay hidden. Leave a value blank to keep it or enter a replacement. References such as `${GITHUB_TOKEN}` remain visible.
- **Override in project** replaces the entire shared entry. Re-enter its variables. **Restore shared** removes the override.
- **Delete** affects the current level only. Remove specialist references first.

## Swarm

Open [Swarm](swarm.md) under the level you want to edit. Check **Used in projects**
before changing a shared specialist. Shared pipelines can select only shared
specialists. Shared chains and providers use shared providers. Delete a pipeline
only after removing references from other pipelines and projects.

## Observers

**Shared → Observers** configures automatic repairs for questions, failed
steps, conflicts and refused deliveries. Human reviews and questions marked
**Human needed** always wait for a person.

1. In **Main**, set concurrent workers (1–20), repairs per window (1–50), window length and retry interval in seconds.
2. Choose the **Specialist** and connect **Projects**. A blank project limit uses the shared capacity.
3. Save all three tabs together. **History** remains readable when observers are off.

## Projects

**Shared → Projects** lists [registered repositories](../usage/repositories.md),
including disabled ones.

- Use "New folder" beside "Add project" and optionally choose a parent. Drag a project to a folder or use its move button. Choose "No folder" to return it to the root. The plus button on a folder adds a project there. Moves take effect immediately and leave the repository path on disk unchanged.
- Empty folders you create stay in this browser until you remove them. Folders containing projects are shared across panels.
- Under "Tags", open the picker to search for an existing tag or create one. Remove a tag with its × button and save the form to apply your changes. Project tags are independent of task tags.
- In the repository menu, switch between "Projects", "Folders" and "Tags". Search and scroll within each list. Select folders or tags, preview matches under "Projects" and choose "Show projects".
- A project must match any selected folder (including descendants) and any selected tag. Leaving a group empty removes that condition. The browser remembers the selection. "All projects" clears it.

| Action | Effect |
| --- | --- |
| Disable | Hides the project from pickers. The panel falls back to the default repository if needed. |
| Change path | Moves queued tasks with the project. Finish active runs first. |
| Service registry | Inspect the [linked project](../configuration/integrations.md#linking-projects), correct its path or repeat matching. |
| Remove from list | Requires confirmation and no unfinished runs or queued tasks. An empty running queue is fine. |

## System

Check daemon and panel versions, the log path and [network status](../configuration/network.md)
here. Proxy credentials stay hidden.

- **[Attachment storage](../configuration/attachments.md)** — Switching between local and S3 affects new uploads only. Set AWS credentials in the daemon environment and restart the daemon after changing credentials.
- **[Statistics](../configuration/stats.md)** — Excluding a project stops collection and hides it from reports. Existing records remain. Changes apply immediately.

- "Restart panel" restarts the panel on its address with its token; the page comes back by itself. The daemon and its agents keep running.
- "Restart daemon" runs `aip daemon restart --web` as a separate process. While agents work the panel asks again, and "Restart, stopping the agents" runs it with `--force`.
- "Stop daemon" asks for confirmation and runs `aip daemon stop --web` as a separate process.
While agents work the panel asks again, and "Stop, stopping the agents" runs it with `--force`.
The page stays open: a [stand-in process](../usage/daemon.md#the-panel-and-the-daemon) serves it while the daemon is stopped.
- A stopped daemon shows "Start daemon": it starts the daemon, which takes the panel back. The panel cannot be restarted while the stand-in serves it.
- A panel started by `aip web` itself cannot restart, stop or start anything: do it in the terminal.
- The page waits up to 30 seconds for the part to answer, and otherwise points to the daemon log.
