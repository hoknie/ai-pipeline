# Settings in the web panel

The "Settings" section is a set of forms for the [`aip/` configuration](../configuration/README.md), in two tabs.
"Shared" edits the shared `settings.yaml`, and "Project" edits the `aip/settings.yaml` of the selected repository.

A block under the tabs, "Where the settings are saved", shows the file the open group saves to.
On "Project" it also has a "Project" selector with the full path of the repository; choosing one switches the repository of the whole panel.

The groups "Queue" and "Tags" show no file.
"Swarm" on "Shared" shows the shared directory, and on "Project" a note that every entry is saved to the file of its level.
Without repositories "Project" shows only a note.

The address is `#settings/<tab>/<group>`, for example `#settings/global/delivery` or `#settings/project/queue`. An unknown group opens "General" of the tab.

## Shared groups

"General" (runs, working copy, naming), "Agents" (defaults, Claude, OpenCode and Antigravity, and the tab ["MCP servers"](#mcp-servers)), "Delivery", ["Queue"](#queue-group), "Runtimes" (Claude, OpenCode and Antigravity CLI), ["Swarm"](#swarm), ["Observers"](#observers), ["Projects"](#projects) and ["System"](#system).
Fields of `web.*`, `runtimes.*`, `network.*`, `attachments.*`, `queue.*` and `stats.*` exist only here.

### Queue group

The group "Queue" of "Shared" holds the [`queue`](../configuration/README.md#queue) section: "Mode" (`project` or `global`) and "Agents at once" (`queue.max`, the limit of the machine in both modes).
It is a form with "Save".

Quota pools (`queue.pools`, `queue.default_pool`) are written in `settings.yaml`; the hint of the field says so.
A waiting group names the limit that holds it: `queue.max`, `swarm.max` or a pool.
Changing the mode pauses every queue.
In the global mode the group "Queue" of "Project" says that the settings of the project queue do not apply.

## Project groups

"General", "Agents", "Delivery", "Queue" and "Tags".

- ["Queue"](queue.md#queue-modes) holds the modes of the queue, which switch at once without "Save".
- "Tags" is the [tag catalog](../usage/tags.md) of the repository, in two cards: "Regular tags" (label, name, color, delete) and, when there are any, "Linked task tags" (name and delete, without a color choice).
Tags are selected with checkboxes (also "all in the card") and deleted together with "Delete selected" after one confirmation.

[Linked task tags](../usage/tags.md#linked-task-tags) are shown as `#115: name`.
The label is a link to the task that created the tag.
These tags are not offered in the tag pickers, cannot be created there, and are never sent when other tags of a task or run change.

## Forms

- Every field of `settings.yaml` that the panel shows is a form control: a switch, a selector, a number, a text, a duration (`30m`) or a list of strings.
- "Save" writes all changed fields of the group to the file of the tab in one write; comments and other keys of the file stay.
"Discard changes" returns the form to the saved values.
An empty field removes the key.
- "Shared" does not change a value set in the project file, and "Project" does not change the shared file.
- On "Project" a field set in the project has the button "Inherit", which removes the key from the project file.
A field without a project value shows the shared (or built-in) value with a mark of where it comes from.
- Errors of validation are shown at the fields. If the file was changed after it was read, the form offers "Reload".
- Leaving a group, a tab or a project with unsaved changes asks for confirmation.
- A group with configuration errors gets a mark, and the errors are shown in the group. Errors of specialists and pipelines are shown in "General".
- "Runtimes" lists every runtime (Claude, OpenCode, Antigravity CLI, Codex CLI, Kilo Code CLI, Cline CLI, GitHub Copilot CLI) with its state and command; switched-off ones are dimmed.
The search filters the list by name or key.
  - Until one is chosen, the right part is an overview: command, arguments and the number of variables, never their values.
  - `#settings/global/runtimes/<name>` opens one runtime.
Its card starts with the switch "Enabled": all runtimes are off until you switch them on, and an off one is marked "(off)".
"Save" writes only that runtime.
  - Leaving a form with unsaved changes asks first. See [Runtimes](../configuration/runtimes.md).
- Environment variables of a runtime are added one by one: fill "Name" and "Value", then press Enter or "Add variable" and repeat for the next one.

## MCP servers

The group "Agents" has two tabs, "Main" (defaults and the three agents) and "MCP servers", on both "Shared" and "Project". The address is `#settings/<tab>/agents/mcp`; an unknown tab opens "Main".
The agent cards set the MCP inheritance mode and additional settings as JSON objects.
An invalid object is reported at the field and is not saved. The project can inherit the shared value.
See [runtime settings](../configuration/runtimes.md#runtime-overrides) for where each object goes and which keys aip reserves.

The tab lists the servers of the [`mcp_servers` catalog](../configuration/specialists.md#mcp-servers), each with its command, a mark of where it is defined ("Shared", "In project" or "Project over shared") and the number of specialists that get it.
Without servers the tab explains what the catalog is and offers "New server".

A server marked "All specialists" goes to every specialist; the others are chosen in the specialist form, in the field "Catalog MCP servers".

- "New server" and "Edit" open the form: name (a new server only), command, arguments (one per line), variables and the switch "All specialists".
A variable is a name and a value, which may be a reference such as `${GITHUB_TOKEN}`.
- The panel never receives the values of the variables. A saved variable is shown as set, and an empty value keeps it; fill the value to replace it. A reference `${NAME}` is shown as it is written.
- On "Project", a shared server is read only and has "Override in project": the form opens with its values, and the project server replaces the shared one as a whole (the values of its variables are not copied).
"Restore shared" removes the project server.
"Delete" removes the server from the file of the level of the tab only.
- The daemon refuses to delete a server that a specialist names in `mcp_servers` and shows the reference.
- Leaving the form with unsaved changes asks for confirmation.

## Swarm

The group "Swarm" is the [swarm window](swarm.md) with its five tabs; it is on both tabs of the settings.
The address is `#settings/<tab>/swarm/<window tab>[/<entry>]`, for example `#settings/global/swarm/providers/anthropic`; a pipeline entry may carry a section: `#settings/project/swarm/pipelines/actions/commit`.

An unknown window tab opens "Specialists". The addresses `#settings/global/specialists`, `#settings/global/pipelines` and `#settings/global/chains` lead to the matching tab of the window.

On "Shared" every tab edits the shared files only and writes no project file; a change applies in every repository that has no project file of the same name.
Changing the settings tab keeps the window tab and drops the open entry.

- "Specialists": the list holds the specialists with a shared file.
The block "Used in projects" shows the repositories where the specialist is used, with the pipeline and step, `split` or delivery field that refer to it; "Delete" stays disabled while it is used anywhere.
- "Pipeline": the list holds the pipelines with a shared file, with search by id, name and tag.
Only shared specialists can be chosen for the steps.
"Delete" stays disabled while another pipeline or a project refers to it.
- "Chains" and "Providers" offer shared providers only.

## Observers

The group "Observers" of "Shared" sets the agents that take a task after an incident
(a question, a failed step, a conflict or a refused delivery) and try to repair it.
The address is `#settings/global/observers/<tab>`; an unknown tab opens "Main", and
choosing a tab changes the address. The three settings tabs are one form: "Save"
writes them together, and the errors of validation are shown at the fields.
"History" is a separate read-only tab and does not depend on whether observers are enabled.

- "Main": the switch "Enable observers", "Workers" (1 to 20, how many observers work at once), and "Repairs per window" (1 to 50).
"Repair window" and "Interval between attempts" are in seconds and set the window duration and the pause between attempts.
Questions with a human review or marked "Human needed" are never taken by observers: they always wait for a person.
Under the fields are the repairs in progress and the number of tasks waiting for a worker; they follow the stream without a reload.
- "Specialist": the fields of the specialist that works as the observer, as in a specialist form, but without the slug, tags, limit and queue.
- "Projects": the repositories of the registry, each with a switch "Connect" and the field "Workers in the project", empty by default (no limit of its own).
- "History": saved attempts by the observer across all projects, newest first.

## Projects

The group "Projects" of "Shared" manages the [projects of the daemon](../usage/repositories.md#projects).
On the left is every project, disabled ones too (marked "Disabled"), with its slug, path and runs waiting for an answer, a search by name, slug, path, folder or tag, and "Add project".
The address is `#settings/global/projects/<slug>` for a project and `#settings/global/projects/new` for a new one.

- Use "New folder" beside "Add project" and optionally choose a parent. Drag a project to a folder or use its move button. Choose "No folder" to return it to the root. The plus button on a folder adds a project there. Moves take effect immediately and leave the repository path on disk unchanged.
- Empty folders you create stay in this browser until you remove them. Folders containing projects are shared across panels.
- Under "Tags", open the picker to search for an existing tag or create one. Remove a tag with its × button and save the form to apply your changes. Project tags are independent of task tags.
- In the repository menu, switch between "Projects", "Folders" and "Tags". Search and scroll within each list. Select folders or tags, preview matches under "Projects" and choose "Show projects".
- A project must match any selected folder (including descendants) and any selected tag. Leaving a group empty removes that condition. The browser remembers the selection. "All projects" clears it.
- The form of a project has "Name" (empty: the directory name), "Slug", "Path" with "Change path…", the switch "Enabled" and "Color".
Below are when it was added and its unfinished runs, runs waiting for an answer and queued tasks.
- "Save" sends the changed fields; a refusal of the daemon, such as a taken slug, is shown at its field. Leaving a form with unsaved changes asks first.
- Disabling the selected repository of the panel selects the default one. A disabled project is not in the repository picker, in the picker of a new task or in "Project" of the project tab.
- "Change path…" moves the project to another root.
The field starts with the current path (`~` for the home directory), takes `~/…`, and has "Browse…".
The queued tasks move with the project; the dialog keeps the refusal while the project has unfinished runs.
- "Service registry" is under the form of a project with a service registry connection.
Per connection: the status of the matching, the linked registry project with its source and "Open in the registry", a path field with "Save path" (a refusal of the registry is shown at the field), "Match again" and "Reset".
See [Linking projects](../configuration/integrations.md#linking-projects).
- "Project settings" and "Queue" make the project the selected repository and open its settings or its queue.
"Remove from list" asks first.
The daemon refuses while the repository has unfinished runs or queued tasks; a queue left running without tasks does not hold it.
Removing the selected project selects the default one and the browser forgets the choice.

## System

"System" shows the state of the [daemon](../usage/daemon.md) (pid, version, build, whether agents work) and of the panel (pid, address without the token, access, build), refreshed every 3 seconds, and the path of the daemon log.

- The card "Network" shows the [state of the network](../configuration/network.md): "Check is off", "Available" or "Unavailable" with the reason, when the state changed, when it was last checked and the proxy of the check (from the settings or the daemon environment) without its login and password.
It updates on the `network` event and with the poll.
- The form "Network" sets the `network` section of the shared settings. Changes apply from the next check, without restarting the daemon; while the network is down, agents do not start.
- The form "Attachments" sets the shared `attachments` section: choose "Local folder" (the default) or "S3", then set the bucket, region (`us-east-1` by default), endpoint, prefix (`aip/attachments/` by default) and path-style addressing (off by default).
  S3 fields are unavailable while "Local folder" is selected.
The status card shows only whether `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are set in the daemon environment, not their values; S3 without credentials shows a warning.
  Credentials must be set in the daemon environment (optional `AWS_SESSION_TOKEN`); restart the daemon after changing credentials.
Switching storage applies to new attachments without restarting and does not move existing attachments.
See [Attachment storage](../configuration/attachments.md).
- The form "Statistics" sets the `stats` section of the shared settings: "Collect statistics" and the excluded projects. See [Statistics](stats.md).
  - Excluded projects are chosen from the list of projects, with the path. A path that is not in the list is marked "not in the registry" and can be removed.
  - An excluded project is no longer collected and is hidden from the reports; its records stay.
  - Changes apply without restarting the daemon.
- "Restart panel" restarts the panel on its address with its token; the page comes back by itself. The daemon and its agents keep running.
- "Restart daemon" runs `aip daemon restart --web` as a separate process. While agents work the panel asks again, and "Restart, stopping the agents" runs it with `--force`.
- "Stop daemon" asks for confirmation and runs `aip daemon stop --web` as a separate process.
While agents work the panel asks again, and "Stop, stopping the agents" runs it with `--force`.
The page stays open: a [stand-in process](../usage/daemon.md#the-panel-and-the-daemon) serves it while the daemon is stopped.
- A stopped daemon shows "Start daemon": it starts the daemon, which takes the panel back. The panel cannot be restarted while the stand-in serves it.
- A panel started by `aip web` itself cannot restart, stop or start anything: do it in the terminal.
- The page waits up to 30 seconds for the part to answer, and otherwise points to the daemon log.
