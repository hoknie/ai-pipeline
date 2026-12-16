# Queue in the web panel

The "Queue" section adds, orders and runs tasks. How the queue behaves is described in [usage/queue.md](../usage/queue.md); this page covers where things are in the panel.

## Layout

- The top bar shows the queue state and lets you start or pause the queue. Use "+" in the app header to add a task. Open "Queue controls" to see the slot usage, task counts and the "Queue settings" link.
- Set "Parallelism" in "Queue controls" to run 1 to 20 tasks at a time. The buttons save immediately. Press Enter or leave the field to save a typed value. Changing this limit keeps the queue in its current state.
- Expand "Take filter" below the bar to choose which tasks the queue takes. Use the filter buttons to search and select values, then remove individual selections with × or reset all filters.
- Below the controls are the running runs and the waiting tasks. A running run's card shows its duration and tokens.
- Runs the queue skipped because of a problem are in the "Skipped with a problem" block. They do not count as taken places.

## Task rows

Drag a task by its handle to reorder it, or use `Alt+↑` / `Alt+↓`. A task cannot move above a queued parent or blocker, and neither can move below the task. This also applies when a filter hides a row.

Click a row or press Enter on it to edit the task in the right panel. The panel fills narrow screens. Long descriptions scroll inside the editor in both visual and Markdown modes. Escape and the close button keep unsaved changes for the next time you open that task. "Cancel" discards them. The row buttons work independently.

- ["Postpone"](../usage/queue.md#postponed-tasks): it stays pressed while the task is postponed, and pressing it again puts the task back;
- "Remove". For the task of a finished run the confirmation says that the worktrees and internal refs of the run will be [deleted](../usage/runs.md#cleaning-up) and the run cannot be retried afterwards;
- "Run now" ("Continue" on a paused or frozen task). Its tooltip carries the warning about [freezing](../usage/queue.md#freezing).

"Run now" on a task that is not ready asks to confirm "Dependencies are not met" and lists them.

The task form has a "Provider" combobox over the providers of the project (of all selected projects in several); it can create one. See [Providers in the panel](providers.md#choosing-a-provider-elsewhere).

A task with links shows them on a second line, grouped by kind; see [Links](#links). Only the "Blocked by" links affect readiness and the "Dependencies are not met" confirmation. A chip of another project carries the project name and opens that project's queue.

## Runs out of line

- "Return to the queue" is on a skipped run only when it has failed or cancelled groups to retry. It is also in the header of any run with failed or cancelled groups that is not in its queue. The run becomes the first task, marked "Return" with a link to the run.
  Only its place and its "Blocked by" links can be changed; the other links are shown locked, with an "Edit on the run page" link (the "Links" tab). See [Returning a run](../usage/queue.md#returning-a-run).
- "Remove from list" is on every skipped run. After a confirmation the card disappears; the run itself does not change.

## The task form

"New task" opens a dialog with two columns: the task on the left (repository, title, the "Task / Groups" switch, then the text or the groups, then the attachments under the text) and a column of properties on the right, split into titled sections: "Projects" (only in several projects), "Run", "Links", "Tags" and "Delivery". On a narrow screen the columns stack.

**Ctrl+Enter** (⌘+Enter on macOS) adds the task from any field, like "Add".

- **"Repository"** defaults to the repository selected in the top bar. Choosing another one adds the task to its queue and does not switch the panel. The pipelines, the link choices and the delivery defaults come from that repository; the links are cleared on a switch, the text and tags stay.
- **Title and text or groups** describe the task; the pipeline, the variant and the provider are in "Run".
- **"Links"** holds one row per [link](../usage/queue.md#task-links): a kind and a task picked by number or title; "Add link" adds a row, and the × on a row removes it.
- **"Postpone"** adds the task [postponed](../usage/queue.md#postponed-tasks). The switch is only in the new task; for an existing task the "Postpone" button in the list changes the flag.
- **"Attachments"** has an "Attach files" button and a drop zone. Each file is uploaded at once, with its progress shown. A file over 20 MB, an eleventh file and a repeated name are refused with a message and stay out of the list; a failed upload shows its error and is not sent with the task. "Add" is unavailable while a file is uploading.
- **Tags** and **delivery** (a switch "Auto delivery" and the delivery mode, each with a badge: as in the settings or for this task, and a reset icon for its own value) are the [tags](../usage/tags.md) and [delivery settings](../configuration/delivery.md#settings-for-one-task) of the task.
- For local automatic `commit` delivery, **"Target branch"** searches existing
  local branches; **"Create this branch on delivery"** selects a new branch to
  create on successful delivery. For example, select existing `feature/profile`,
  or create `feature/new`; neither choice switches the user's working tree. The
  target is unavailable in server mode or with another delivery mode.
- **"Variant"** chooses a [variant of the pipeline](../usage/queue.md#variants); it is shown only when the pipeline has variants, and changing the pipeline resets it to `default`. The queue and the cards of runs show a badge with the variant name next to the pipeline badge, except for `default`.
- **"Skip steps"** is a multiselect that looks like "Pipeline": it shows the [skipped steps](../usage/queue.md#skipping-steps) by name, or "Do not skip", and opens the list of the steps. Choosing a step toggles its mark and the list stays open. The last unmarked step is unavailable; steps of the chosen variant are marked and fixed.

The buttons are on one row under the form, on the right: "Cancel", "Add and continue", "Add"; in the dialog the row stays at the bottom while the form scrolls.

**"Add and continue"**, next to "Add" in the new task dialog, adds the task and keeps the form open: the title, the text, the groups and every link row except "Parent" are cleared, the other settings stay, and the focus returns to the text. The form of an existing task has no such button.

A copy of a task that [already waits](../usage/queue.md#adding-and-ordering-tasks) in the queue is refused: the form stays open, names the waiting task and offers "Add anyway". Changing the pipeline, the variant, the provider, the text or the groups removes the notice.

### Links

The [links](../usage/queue.md#task-links) of a task are edited in the "Links" block of the task form; the links of a run — in the "Links" section of its page.

- The block of the form shows only the direct links. The section of the run page and the row in the queue also show the inverse sides: "Blocks", "Subtasks" and "Duplicated by".
- The run page shows a collapsible "Links" section under the status line, separated by a rule, only when the run has links. It has two blocks, "Outgoing" and "Incoming". The chips link to the run page or to the project's queue; a chip of the "Blocked by" group carries a state icon, and the × on a direct chip removes the link.
- The "Links" tab among the tabs of the run page is always there, even without links. Rows are added, changed and removed there like in the task form; "Save" applies all changes at once (removals first), "Reset" drops them. An error of the daemon stays under the rows and the edits are kept.
  The "Add link…" item of the "More" menu opens a small dialog with a kind and a task; the "Blocked by" kind is not offered there.
- In the queue, a row's second line holds the chips: the direct groups "Blocked by:", "Parent:", "Related:" and "Duplicates:", then the inverse groups "Blocks:", "Subtasks:" and "Duplicated by:".
  A "Blocked by" chip shows the state of the target (done, waiting, blocked) as an icon. More than three subtasks collapse into "More N" with the full list in the tooltip. A task without links has no second line.
- Hovering over or focusing a row highlights it together with everything reachable over its "Blocked by" and "Parent" links in both directions, including the run cards; "Related" and "Duplicates" never highlight. The branch line on the left still follows the "Blocked by" chains.

### One task in several projects

The button **"In several projects"** in the header of the new task dialog and of the new task page switches the form to another view; the title becomes "New task in several projects".

The left half holds what is shared: name, pipeline and variant, text and the shared tag.

- "Add" is available with two or more projects and sends one request, so every project gets its task or none does.
- "Variant" and the pipeline list offer only pipelines that every selected project has; without any, the form says so and does not add.
- Under the text there is an optional **"Addition for <project>"** field per project; it is appended to the shared text of that project.
- **"Shared tag"** is filled from the title (up to 30 characters, cut at the last whole word); an empty field means no tag. See [shared tag](../usage/tags.md#shared-tag-of-a-task-in-several-projects).
- **"In turn"** makes the task of each project wait for the previous one; off by default.
- A target such as existing `feature/profile` or new `feature/new` applies to
  every selected project separately. Each repository must satisfy the selected
  strategy; if one does not, none of the tasks is added.
- Groups, attachments and the project tags field are not shown. An error of the daemon names the project and the entered data stays. See [one task in several projects](../usage/queue.md#one-task-in-several-projects).

### The text editor

The text of a task and of each group opens in a visual Markdown editor with its own toolbar. Paragraphs, headings, ordinary and task lists, quotes and GFM table cells can be edited visually, including strikethrough. Unknown fragments remain literal, with their source available for direct editing. The document has one selection and undo/redo history across blocks.

- "Markdown source" switches to direct editing of the same draft and back without submitting or changing it. Formatting buttons are unavailable in source mode.
- Click unused space inside an enabled visual field to put the caret at the beginning of that field. Clicking text still places it under the pointer.
- The heading menu chooses H1–H6 for the current paragraph. "Horizontal rule" inserts a visible separator at the selection, keeping the surrounding paragraphs. Each formatting command can be undone in one action; headings and rules are preserved in Markdown source and when reopening the description.
- In task and group descriptions, a standalone task key uses the registered project slug in uppercase
  and its task number: for the slug `aip`, write `AIP-477` (or `**AIP-477**`). If that task is visible
  and named "Check the queue", the visual editor and description reader show `AIP-477: Check the queue`.
  Only `AIP-477` remains editable; the title is a generated link label. Markdown source remains
  `AIP-477` or `**AIP-477**`, not the generated title.
- Activate the title link with the mouse or Tab then Enter to open the specific waiting task or run
  in its project. A task that has started opens its run instead. Unknown or inaccessible keys stay
  as written; code, URLs and explicit Markdown links are not enriched. Renaming a project slug stops
  resolution of the old key. Mentioning a key never adds a dependency, parent or other structural
  link; use the "Links" controls for that.
- Ctrl/⌘+B and Ctrl/⌘+I toggle bold and italic; Ctrl/⌘+K opens the link editor for both text and destination. Ctrl/⌘+Z undoes an edit, Ctrl/⌘+Shift+Z redoes it. These shortcuts apply only while the visual editor has focus. Use the arrow keys to move between toolbar buttons.
- Supported formatted HTML is pasted as Markdown. In the visual editor, ordinary Markdown paste is formatted; paste as plain text keeps it literal. In source mode, pasted Markdown stays as source text.
- Code blocks retain their lines and use syntax highlighting for supported languages; unrecognised languages show plain code.
- Mermaid flowcharts, sequence, class, state and ER diagrams and PlantUML diagrams render locally in a disposable worker. Diagram text is never sent to an external rendering service. Edit diagrams in the Markdown source; the original code also remains available below the drawing.
- Diagram rendering loads on demand (a roughly 6 MB worker bundle) and requires a browser with Worker, WebAssembly and OffscreenCanvas support. Inputs are limited to 32,000 characters and rendering to 15 seconds.
- Includes, themes, external resources and Mermaid configuration/click directives are disabled. Invalid or unsupported diagrams show an error with the unchanged source; no external-server fallback is used. The development server must serve the worker isolation policy, otherwise rendering is refused.
- In a form of a task that already runs, both views remain readable and the source switch works, but editing and formatting are unavailable.

## Global queue

With the [global queue mode](../usage/queue.md#global-queue) the section "Queue" shows one queue of all projects instead of the queue of the selected project.

- The top bar shows "Global queue". Open "Queue controls" to see the limit "At most N agents" (`queue.max`).
- Every task and every run carries the label of its project. Waiting tasks stand in the global order; drag a task by its handle (or `Alt+↑` / `Alt+↓`) to a place among the tasks of all projects.
- Use "+" in the app header to open "New task" in the global mode. "Waits for" offers the tasks of all projects, and the delivery defaults follow the configuration.
- In server mode a "Mine" button and an author list hide the tasks, running and skipped runs of the others (address `author=<id|me>`). The filter only hides: dragging then reorders the visible tasks and the hidden ones keep their places.
- Under "Projects" in the take filter, pick individual projects or switch to "Folders" and "Tags". Select any folders (including subfolders) and project tags, then use "Select projects" to replace the selection with the matching enabled projects. The queue saves the current list of projects. Later changes to folder membership or project tags require a new selection.
- The take filter selects projects, pipelines and tag names across projects; it changes only while the queue is stopped. A task matches the tag filter when it has every selected name. Tasks of a disabled project are not taken.
- With no projects selected, pipeline and tag choices come from all enabled projects; selecting projects limits both lists to those projects.
- "Start", "Pause", the parallelism and the reason for stopping are those of the global queue.
- The counter of the section "Queue" counts the waiting tasks of all projects.

## Queue modes

The modes of the queue are in the group "Queue" of the [project settings](settings.md#project-groups) (`#settings/project/queue`). They switch at once, without "Save".

- The switches "Keep running when empty", "Answer questions" and "Skip failed", the answer text and the "On a usage limit" selector are the [queue settings](../usage/queue.md#queue-settings).
- "Auto delivery" and "Delivery mode" write `delivery.auto` and `delivery.mode` only to the project `aip/settings.yaml`. A value that comes from the shared `settings.yaml` is shown as it is; changing it sets the project file. The file is shown under the control.

A queue stopped by a [usage limit](../usage/queue.md#usage-limit) shows which agent ran out, when the limit resets and, with `wait`, when the queue resumes by itself. "Pause" cancels the automatic start. A group waiting for the reset shows "Limit until HH:MM".

## All projects

With "All projects" chosen in the repository picker, the section shows the queue of every enabled project, ordered by name.

- Each project is a block: name, state, parallelism, "Start", "Pause" and "Open the project queue", which leaves the mode and selects the project.
- Inside a block are the reason to stop, "Running from the queue" and the waiting tasks, with the actions of the project page. Every action goes to the queue of its own project, and a task can be dragged only inside its block.
- "New task", "Start all" and "Pause all" stand above the blocks. "Start all" starts each stopped queue with a waiting task that is not postponed. "Pause all" pauses each queue that is running or waits for a usage limit to reset. A button is disabled when it has nothing to change.
- Each queue gets its own request. A refusal of one does not cancel the others, and the notice names the project and the reason.
- Projects with nothing to show (no tasks, no runs, no reason to stop, stopped) collapse into the line "Empty queues: …"; a name in it opens the block.
- Autopilot, answers, skipping of failed tasks, the limit behaviour and the take filter stay on the page of the project.
- The "New task" dialog starts on the last project you chose.
