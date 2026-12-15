# Running tasks

A run is a task being worked on: its groups, steps and result. This page follows a run from start to cleanup. For the terms see [getting-started/concepts.md](../getting-started/concepts.md), for every command see [usage/cli.md](cli.md). The same actions are in the [web panel](../web/runs.md) and in the [MCP tools](../hosts/mcp-tools.md).

## Starting a task

```sh
aip run start feature --task "Add a login form"
aip run watch
```

- `aip run start` puts the task at the end of the repository's [queue](queue.md) and starts the queue if it is stopped. Tasks from `swarm_run` and `/aip:run` go through the queue too.
- A run is created when the queue takes the task. If all places are taken, the command prints the position in the queue and "N of M places taken", and the task starts when a place frees up.
- To pass several independent tasks, use a file with a list of `{ title, task }` entries: `aip run start feature --groups groups.yaml`.
- A run gets a short title and an English name on its own (see [`naming`](../configuration/README.md#naming)). `--title` sets the title yourself.

Options of one task:

| Option | Read more |
|---|---|
| `--auto-deliver`, `--no-auto-deliver`, `--delivery-mode` | [Settings for one task](../configuration/delivery.md#settings-for-one-task) |
| `--variant <id>` | [Variants](queue.md#variants) |
| `--skip <step>` | [Skipping steps](queue.md#skipping-steps) |
| `--after <id>` | [Dependencies](queue.md#dependencies) |
| `--tag <name>`, `--parent <run>` | [usage/tags.md](tags.md) |

A run starts from a snapshot of your working tree, so specialists also see your uncommitted edits (see [`workspace`](../configuration/README.md#workspace)). While the swarm works, your branch, index and working tree stay untouched.

## Following a run

```sh
aip run list                    # active and recent runs
aip run list --mine             # server mode: only your runs; or --author bob@corp.com
aip run watch [run-id]          # redraw until it finishes
aip run show <run-id>           # the groups of one run
aip group show <run-id> <group> # attempts, verdicts, remarks, tokens, changed files, the tail of the log
```

- A run that has a variant other than `default` shows `<pipeline>:<variant>` in the `PIPELINE` column; in `--json` every run has `variant` and `variantName` (`default` for runs made before variants).
- `--mine` (the owner of the profile or token) and `--author <email>` are for server mode and exclude each other; in local mode, with a profile without an account, or with an unknown email they fail with a non-zero code. They also work on `aip queue list`.
- `aip run list` shows each run with its task number (`#` column), the first line of its task and a summary of changes (`2 files +367 −0`). With a run id, it prints the table of that run's groups.
- A pipeline with a `name` is printed as `<name> (<id>)`; without a `name`, as the id.
- `aip run show` prints a `System:` line with the system stages in the order split, commit message, resolver, observer and delivery, for example `System: split done · message running · delivery pending`. A failed delivery shows its first reason there, even when no resolver ran.
- A waiting group has a `NOTE` saying what it waits for, for example `waiting for coder` or `waiting for network: interface wt0 is down`. The `Groups:` line counts them as `waiting N`.
- `Steps:` lists the steps of the group pipeline. Without color a mark follows a step: `[done]` (every group passed it), `[active]` (a group is on it) or `[skipped]`; a step ahead has none. `Progress:` counts the steps the groups passed, for example `3/7 steps`, and while the run is not finished adds `working changes 4 files +120 −8`. Neither line is printed while the task is being split.
- In a terminal `aip run watch` draws on the alternate screen, in place, and shows the last log line of each running group (`login: Editing src/login.ts`, asked at most every 2 seconds). Ctrl+C restores the screen and prints the last view once. In a pipe it prints each view whole, separated by an empty line.

For a live stream of changes, `aip events --json` prints a snapshot and then one JSON line per change.

## Lessons from earlier runs

Every attempt of a specialist gets the objective lessons of the last 50 finished runs of the repository: failed deliveries, changes outside the worktree, denied tool calls and rejected results. A lesson says how many of how many attempts showed it (`4 of 12 attempts`), on which tasks (`#7`, `#8`) and when it was last seen; a pattern never replaces a look at the current code.

```sh
aip run lessons <run-id>        # what the lessons of this run say, for every specialist
aip run lessons <run-id> --json
```

- The lesson of a specialist is written under the state directory as `lessons/<repository-hash>/<specialist>.md` and reaches an attempt as the `aip-lessons` skill: the attempt gets the `Skill` tool and a line in its system prompt to read the skill before it starts, even when the specialist has no skills of its own. A runtime that does not load extra skills logs a warning instead.
- The file is plain markdown with a front matter, so a person can open it and remove a rule: delete its `- [rule-id] …` line and the rule moves to `## Removed lessons` and stops reaching attempts. Delete its line from `## Removed lessons` (or the whole section) to let the rule come back.
- The block is capped at 4000 characters and 12 lessons: the most frequent and severe come first, and a lesson that does not fit whole is dropped, never cut.
- The file is capped at 12000 characters. A rule whose pattern is no longer seen in the window moves to the `## Archived lessons` section instead of being deleted: attempts do not get it, and it returns to the active list when the pattern comes back.
- When the file would exceed its cap, the oldest archived rules leave first, then the least important active ones. What the file keeps and what the block offers always agree.
- A specialist without lessons gets no skill and runs unchanged; the version and the date in the file change only when the lessons or the archive change.
- The command answers for any run and reads the finished runs of the same repository.

## Probes of another harness

A probe repeats the task of a run on the same base commit and with the same configuration, but with another harness: `none` gets no [lessons](#lessons-from-earlier-runs), `full` gets them as every ordinary run does.
It is a new run with its own id, so its commits live in its own `refs/aip/<run>/…` and its groups work in their own worktrees: nothing of a probe reaches your working tree until you ask.

```sh
aip run probe <run-id>                 # the other harness of the run, then the task runs again
aip run probe <run-id> --harness full  # a named harness; a probe of a probe can come back to full
```

- The same input is what a run was launched with: the task or the prepared groups, the base commit and the launch configuration — the pipeline, the configuration snapshot the run follows now (its variant and the skips it started with included), the provider, the attachments and the number of the task.
- The probe takes its own copy of exactly that, without resolving the configuration again; a later `aip run variant` of either run changes only that run. The harness is the only difference; `aip run probe` refuses the harness the run already has.
- Runtime state is not input and is not repeated: steps skipped later with `aip run skip`, skill versions pinned by earlier attempts, passed steps and delivery stay in the run the probe copies. Both runs start the same task from the same commit; what they do with it is what you compare.
- A probe is never delivered automatically, whatever `delivery.auto` says: its merged groups stay `pending` until [`aip run apply`](../configuration/delivery.md) names them. Comparing the results and choosing the better one is a separate step.
- Probes are not part of the lessons: only main runs teach later attempts. The probe itself gives its attempts no lessons when its harness is `none`.

## Answering a specialist

A group in `needs_human` waits for you. Its question is in `aip run list` and `aip group show`.

```sh
aip group answer <run-id> <group> "Use the existing session table"
```

The answer resumes the step, in the same session when the runtime can continue it. A specialist can ask [several questions at once](../configuration/pipelines.md#questions). A running queue can [answer by itself](queue.md#answering-questions).

## Retrying

```sh
aip group retry <run-id> <group>
```

A retry continues a failed or cancelled step from where it stopped, or retries the merge after a conflict. It re-reads the [permissions](../configuration/permissions.md#refreshing-permissions), so a pattern you added to `allow_commands` applies. Failed or cancelled delivery steps are repeated through [`aip run apply`](../configuration/delivery.md#automatic-and-manual-delivery).

To put a run back in line, not retry it at once, see [Returning a run](queue.md#returning-a-run).

### Retry with the current configuration

An ordinary retry keeps the model, the runtime and the prompt of the snapshot, so a mistake there (a model name with a typo fails every attempt with `model_not_found`) survives every retry. Fix the specialist and retry with the current configuration: `aip group retry <run-id> <group> --refresh-config`, `swarm_retry` with `refresh_config: true`, or "Retry with current config" in the panel.

- Every specialist of the snapshot that is also in the current configuration takes its whole definition from it: `model`, `runtime`, `prompt`, `skills`, `timeout`, `max`, `permissions`, `allow_commands`, `tools`, `queue`. `claude.edit_mode` and `claude.settings` are taken too.
- A specialist removed from the configuration keeps its snapshot definition.
- The pipeline (steps, `on_reject`, `additional_prompt`, the split), the delivery settings and skipped steps stay as in the snapshot. Passed steps are not repeated.
- The new definitions apply to all following steps of all groups of the run.
- The retried group gets a warning with the changes, for example `config refreshed: reviewer model opsu → opus`. A changed prompt is listed as `reviewer prompt`, without its text. Nothing changed gives `config refreshed: no changes`.
- If the configuration does not load or pass validation, the retry is refused with `configuration not loaded: …`, and the run does not change.

### Chain models that follow a provider role

A [chain item](../configuration/providers.md) with `provider: example` and `model_role: think` follows that role when the configuration is loaded, not whenever an attempt starts. The run stores the resolved model and its options in its own snapshot.

For example, suppose Think resolves to `example/A` when a run starts, then you change only the provider file so Think resolves to `example/B`:

- A new run uses `example/B`. An item with explicit `model: example/A` still uses A; matching a role's old model does not turn a fixed item into a role reference.
- An attempt already running on A is not stopped. Its history remains A, and the old run keeps A for ordinary retries, session continuation and daemon recovery.
- `aip group retry <run-id> <group> --refresh-config` loads the current configuration and accepts the newly resolved chain for subsequent selections in all groups of that run. The next fresh selection uses B; earlier attempts remain A. Existing rules for continuing a saved session still apply.
- If the provider or role reference is invalid, the refresh and retry are refused together: neither the snapshot nor the attempt history changes.

Changing a role does not edit the chain file, migrate existing fixed model IDs, or refresh active runs automatically.

## Skipping a step

```sh
aip run skip <run-id> review          # skip it for the whole run
aip run skip <run-id> review --off    # bring it back
```

This works on a step that is running or still ahead. A running step is stopped without a commit, and its partial changes stay uncommitted in the group worktree. A step every group has passed cannot be skipped.

## Changing the variant

```sh
aip run variant <run-id> strong       # follow another variant of the pipeline
aip run variant <run-id> default      # back to the pipeline as it is
```

In the panel it is **More → Change variant…** of a run that is not finished; the item appears when the pipeline has a variant besides `default`.

- The steps, the skipped steps and the passed steps stay. Each step takes the specialist, model and additional prompt of the new variant from the current configuration; the `skip` of the new variant is not applied.
- A running step whose definition changed is stopped without a commit and starts again with the new variant in a new session, keeping the remarks and the answer it had. Its partial changes stay in the group worktree. A step whose definition did not change keeps running.
- The switch is refused for a finished run, an unknown variant, a configuration that does not load, or a pipeline that no longer has a step of the run.

## Changing the provider

```sh
aip run provider <run-id> openai      # follow another provider
aip run provider <run-id> --none      # no provider: the chains take their items by the rules of their modes
```

In the panel it is **More → Change provider…** of a run that is not finished; the item appears when the project has [providers](../configuration/providers.md).

- A running step whose chain item changes with the new provider is stopped without a commit and starts again on that item in a new session, whatever the mode of the chain, keeping the remarks and the answer it had. The attempt shows `provider changed: zai → openai`. Its partial changes stay in the group worktree.
- A step with an explicit runtime and model, or whose item stays the same, keeps running. Actions, merges, delivery, the name generator and the observers are not touched.
- A group that waits (queued, for a limit or the network, paused, or with a question) takes the item of the new provider with its next attempt in a new session; its question and answer stay.
- Session continuation and a network retry keep the previous item only when it belongs to the chosen provider; otherwise the step starts on an item of the provider in a new session.
- `--none` does not stop a running step. Following attempts choose the item by the rules of the chain mode, so a group that waits with a question may start a new session when that choice differs from the item of its last attempt.
- The chains come from the snapshot of the run; a missing, disabled or empty chain still gives `defaults.runtime`. To take the chains of the current configuration, retry with `aip group retry <run-id> <group> --refresh-config`.
- The switch is refused for a finished run, an unknown or disabled provider, a configuration that does not load, or a chain of a running or waiting step that has no enabled item of the new provider. Choosing the current provider changes nothing.
- On a run that returned to the queue the same switch is `aip queue edit <item> --provider …`.

## Stopping a run

- `aip run cancel <run-id>` stops a whole run, `aip group cancel <run-id> <group>` stops a group. `aip group retry` continues a cancelled group from the interrupted step.
- `aip run pause <run-id>` stops the agents and moves the run to the end of the queue: see [Pausing a run](queue.md#pausing-a-run).

## Getting the result

When the run is finished, its changes land in your working tree as uncommitted changes:

```sh
git diff        # review and commit it yourself
```

The changes are merged with your uncommitted edits. Modes, manual delivery, conflicts and the resolver are in [configuration/delivery.md](../configuration/delivery.md).

## Cleaning up

Worktrees and internal refs are removed by themselves after delivery. To do it by hand:

```sh
aip run clean                # list finished runs that can be cleaned up
aip run clean <run-id>       # remove the worktrees and internal refs of a finished run
aip run clean <run-id> --all # also delete the branch aip/<run-id>
```

- Cancelling a run deletes nothing, so you can look at its worktrees. Clean it up afterwards: `aip run clean <run-id>`, or "Clean up…" in the [panel](../web/runs.md).
- [Removing the task](queue.md#returning-a-run) of a failed or cancelled run from the queue cleans the run up as well.
- A cleaned-up run keeps its record, groups, logs, artifacts and [patch](../web/http-api.md#the-patch-of-a-run). It can no longer be retried, returned to the queue or delivered; the merged groups that were not delivered stay in the patch only.
- `aip run clean <run-id>` goes through the daemon and starts it when needed; the list without an id is read without it. An active run is refused, and so is a run whose task stands in the queue: removing the task cleans it up. `aip run show --json` has `cleanedAt` and `cleanable`.

## Artifacts

A specialist can publish files of its step as artifacts with `swarm_artifact`, before it reports. Use them for reports, logs and build output that should not enter the repository. They are shown on the ["Artifacts" tab](../web/runs.md#a-group) of the group: `.md`, `.log` and PNG, JPEG, GIF and WebP images up to 1 MB can be previewed in a modal, and every file can be downloaded.

- `content` is the text of the file (up to 1 MiB) and is the way to publish reports and logs.
- `path` is a file inside the worktree of the group (up to 16 MiB). A path outside the worktree, through a symlink out of it, or into `.git` is refused. A file that git tracks would also be committed, so use `path` for files git ignores.
- `file_name` is a plain name without a directory (up to 200 characters); `title` defaults to the name without the extension.
- Publishing a `file_name` again in the same attempt replaces the artifact; another attempt makes a new one. A group holds up to 200 artifacts.
- Artifacts never enter a step commit, the merge of the group or the delivered diff. The bytes lie in `artifacts/` of the state directory and live as long as the run record; `aip run clean` leaves them.

## Observers

Observers are agents that take a task after an incident and try to repair it without a person. They are off by default; the [settings](../web/settings.md#observers) of the panel switch them on, and `swarm.yaml` and the CLI cannot change them.

An incident is one of these states of a group:

- a question (`needs_human`) that the queue auto-answers did not settle at this queue step. A question for a person only (a `human_review` check or a `human_only` result) is never an incident;
- a `failed` group, including a group interrupted by a daemon restart;
- a `conflict` group;
- a delivery in `apply_failed`. All groups in `apply_failed` are repaired together.

A group cancelled by a person and a [usage limit](queue.md#usage-limit) are not incidents. The same state after a new attempt of the group is a new incident.

An observer works in one task and has tools only for it: answer a question of a group, retry a group, cancel a group or the whole task with a reason.
The daemon applies the rules a person has: a retry of a group a person cancelled, an answer to a question for a person only, a cancel of a group that waits for such a question, a cancel of the whole task while such a question is open, and any action on a service group other than split are refused. An answer is saved with the author `observer`, so a summary can read `answers: human 1, observer 2`.

- While an incident is repaired or waits for a free worker, the run has the state `repair`.
  Only an incident an observer has taken keeps the run unfinished: `finished` is `false`, `finishedAt` is empty, and `aip run show` prints the step `observer` in the `System:` line (in JSON it is `system` with kind `repair` and the service group `_repair`).
  A task that waits for a free worker keeps `finished` as it was and may have no `_repair` group yet.
  The group never changes the result of the run.
- A delivery incident is repaired in a separate copy where the changes of the task lie over your working tree with conflict markers. When the observer reports `done`, the daemon checks that no marker is left and delivers without force; your edits are never lost. A failed delivery leaves `apply_failed`.
- `done` ends the repair. `rejected` and `needs_human` end it as unsuccessful: the incident stays for a person, and the text of the report is shown in the task. An incident the observer reported on is not taken again.
- Every started repair uses up one attempt of the window of the task: a failure of the observer
  agent — a timeout, a crash without a report, an interruption by a daemon restart, a spawn error
  or a network problem — spends the attempt too, and the failed attempt only shows in the history
  of the observers. Before an observer takes the incident again, the task pauses for the interval
  of the series (`repairIntervalSeconds`, 60 seconds by default); until the pause ends no new call
  of the agent starts, while the queue and the views keep treating the task as waiting for an
  observer. A new repair or giving the task back to the observers clears the pause. An incident a
  person resolves while it waits for a worker is not repaired.
- The first repair of a task opens its window of repairs: at most `maxRepairs` repairs (5 by
  default) start within `repairWindowSeconds` (10 minutes by default), with the pause between the
  attempts. The window and the interval are fixed when the window opens; the limit is read from
  the settings each time. When the attempts are spent in vain and the problem stays, the daemon
  gives the task up to a person: the repairs stop, the mark survives daemon restarts, and only
  giving the task back to the observers opens a new window. An expired window is forgotten
  without a mark, and the next repair opens a new one.
- A usage limit of the observer agent ends the attempt without waiting, does not use up a repair
  and does not stop the queue. The incident is taken again after the reset, without an extra pause.
- A runtime that is off or whose command is not found (`runtime disabled`, `runtime not found`) is unavailable.
  An incident of a group that failed for this reason is not taken while that runtime stays unavailable, and the task is not in `repair`.
  While the runtime of the observer is unavailable, no repair starts and none is used up: a repair that fails this way is given back.
  Switch the runtime on in the settings, and the observers take the incident at once.
- A task with a `hold` (`paused`, `frozen`) is not taken. Pausing a task during a repair stops the agent without using up a repair.
- A task the observer cancelled shows the reason as `Observer cancelled: <reason>`. A cancelled group shows the reason as its `reason`, without the prefix.
- `aip run cancel <run-id>` also stops a repair that is in progress.

Switching observers off, or off for a project, does not interrupt repairs in progress; new incidents wait for a person. In the panel a person can forbid observers in one task, which stops its repair, and give the task back, which clears the ban and opens a fresh window: the repair count, the series and the mark of a spent window go. The ban and the mark survive a daemon restart.
The request for the ban is in the [HTTP API](../web/http-api.md#runs); the settings are in [Observers](../web/http-api.md#observers).

Ordinary review cycles also pass the newest structured finding list to the next specialist,
even when the review's short feedback only names IDs. Older lists are not repeated; managed
review cycles continue to use their existing structured assignment.

## Saving intermediate progress

Specialists can publish `checkpoint.md` through `swarm_artifact`, passing `content`
(at most 12,000 characters). Save confirmed findings with file references, checked areas,
decisions, remaining questions and next actions early; replace the same artifact as work proceeds.
Publishing a checkpoint does not finish the step or send a review verdict to the implementer.
The final `swarm_report` still contains the complete result.

Before a later attempt starts, AIP loads the newest checkpoint of the same run, group,
step and specialist into a separate **Saved progress** section. This works after failure,
timeout, a fresh retry or daemon restart, even when the CLI session cannot be resumed.
The notes remain in artifact storage outside git and are visible in the panel's Artifacts tab.
Missing or unavailable checkpoint bytes do not prevent the attempt from starting.

Checkpoint notes are advisory: verify them against current files and feedback. Accepted human
decisions take precedence, and old test results do not prove the current revision passes.
AIP also records the CLI session as soon as it appears in stdout, rather than waiting for exit;
normal session compatibility and explicit retry policies still apply. Saving an ID does not
guarantee that a CLI can resume its history or that input token usage decreases.

## Run states

`state` in JSON and the `STATE` column in `aip run list`:

| State | Meaning |
|---|---|
| `needs_human` | At least one group (including the split, the commit message and the resolver) waits for a human's answer |
| `active` | Work is in progress |
| `finished` | Everything is complete |
| `failed` | The split step or a work group failed, or the delivery of a merged group ended in `apply_failed`. The state is recalculated after a retry or a successful delivery |
| `cancelled` | The run was cancelled. This takes precedence over `failed` |
| `repair` | An incident of the run is repaired by an [observer](#observers) or waits for a free worker |
| `queued` | A finished run waits in its queue as a [returned task](queue.md#returning-a-run) |
| `paused` | The run is [paused](queue.md#pausing-a-run) |
| `frozen` | The queue [froze](queue.md#freezing) the run |

A run with a `hold` (`paused`, `frozen`) never shows `repair`; its state follows the usual rules, so a `hold` with a question gives `needs_human`. Without a `hold`, `repair` takes precedence over `needs_human`.

An incident that is repaired keeps the run in `repair`, also when observers are switched off meanwhile or the last allowed repair is running. An incident that waits for a worker counts only if an observer can take it: observers are on, the project is connected, the task is not forbidden, it has no `hold`, its window of repairs has attempts left and the task is not given up.

A returned run keeps the statuses of its groups, and `finished` stays `true`, until the queue takes the task; then the state follows the groups again. A run that still has working groups keeps `active` or `needs_human`.

Other fields of a run in JSON:

- `finished`: use it to tell whether a run is unfinished; a run waiting for an answer is not `active`, and it is not finished either.
- `repair`: `allowed` (observers may take the task), `active` (the state is `repair`), `repairs` (how many repairs the open window used), `exhausted` (the window is spent in vain or the task is given up to a person), `incident` (the incident being repaired, or `null`) and `cancelReason` (why an observer cancelled the task, or `null`).
- `waiting`: the number of waiting groups.
- `queueItem`: the id of the queue task that retries the run, or `null`.
- `deliveryStage`: `null` or an object with `status` (`pending`, `delivering`, `applied`, `apply_failed`). With `apply_failed` it also has the `reason` of the first failed group and their slugs in `groups`.

## Group statuses

| Status | Meaning |
|---|---|
| `queued` | Ready to start |
| `waiting` | Held back by the scheduler; see below |
| `running` | A step is in progress |
| `needs_human` | Waits for your answer |
| `merging` | Being merged inside the run |
| `merged` | Done and ready for delivery |
| `conflict` | The merge conflicted; retry it with `aip group retry` |
| `failed` | The step failed; retry it with `aip group retry` |
| `cancelled` | Stopped by you |
| `frozen`, `paused` | The group does not run a step while its run is [frozen](queue.md#freezing) or [paused](queue.md#pausing-a-run) |

A delivery that was refused gives the group `apply_failed`.

The `wait` object of a `waiting` group has `reason` and the details of the reason; `wait` is `null` for other groups. The run itself stays `active`.

- `specialist`: the [`max` of its specialist](../configuration/specialists.md#limits) is reached;
- `capacity`: the [`max` of the repository](../configuration/README.md#max) is reached;
- `limit`: the runtime waits for its [usage limit](queue.md#usage-limit) to reset;
- `network`: the [network check](../configuration/network.md) says the network is down (`until` is `null`), or the last attempt failed because of the network and the group pauses (`until`).

### Network

While the network is `down`, no agent starts in any run and the groups wait with `waiting for network: <problem>`. Agents that already run are not stopped, and command actions are not held. When the network is back the groups start by themselves.

An attempt that ends without a report on a network error gets the reason `network: <problem>`. The group waits 30 seconds, then repeats the same step in the same session. The failure does not switch the runtime of a [chain](../configuration/runtimes.md#runtime-chains) and is not a rejection. After 5 such failures of a step in a row the group fails.
