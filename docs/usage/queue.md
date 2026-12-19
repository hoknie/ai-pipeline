# Task queue

Use `aip run start` to submit work and start a stopped queue. Use `aip queue add`
to prepare work without starting a stopped queue. A running queue may take
the new task immediately. Add `--postpone` if you still need to edit it.

```sh
aip queue add feature --task "Show empty search results"
aip queue list
aip queue start
```

**Nothing moving?** Check the first line of `aip queue list`, then look for a
[question or error](#when-the-queue-stops), an [unmet dependency](#dependencies)
or a [take filter](#take-filter). A run waiting for your answer occupies a slot.

## Adding and ordering tasks

| Goal | Command |
| --- | --- |
| List every enabled project | `aip queue list --all` |
| See your tasks on a shared server | `aip queue list --mine` |
| Submit prepared groups | `aip queue add feature --groups groups.yaml --title "Forms"` |
| Change the request | `aip queue edit <item> --task "New text"` |
| Move it to the front | `aip queue move <item> 1` |
| Remove a waiting task | `aip queue remove <item>` |

A duplicate waiting task has matching work, pipeline, variant and provider.
Use `--allow-duplicate` only when you intend to run it twice.
See also [tags](tags.md), [task links](#task-links) and
[delivery overrides](../configuration/delivery.md#settings-for-one-task).

### Task numbers

In `1. #7 q…`, **1** is the current position, **#7** is the permanent number in
this repository and **q…** is the item ID to use in commands. When work starts,
the run keeps #7 and gets a run ID. Use `aip run list` to find it.

### Postponed tasks

`aip queue edit <item> --postpone` keeps the position but prevents automatic
selection. Clear it with `--no-postpone`. Dependents wait until the task is
delivered. **Run now** can start a postponed task. Starting the queue preserves
the flag.

## Running the queue

```sh
aip queue start --parallel 2
aip queue parallel 3
aip queue pause
```

Parallelism counts runs, from 1 to 20, and defaults to 1. Reducing it lets
active runs finish. Pausing the queue stops intake. To interrupt active work,
[pause the run](#pausing-a-run). A running queue survives a daemon restart.

### When a task sees the previous result

Each run snapshots the working tree at startup. Automatic delivery holds the
slot until delivery completes. With manual delivery, the next run can start
before you apply the changes. Use [dependencies](#dependencies) when one
task needs another's output, especially with multiple slots.

### Running a task right now

`aip queue run <item>` starts a task immediately, even with a full queue.
It can [freeze another run](#freezing). In the [panel](../web/queue.md),
**Run now** asks for confirmation if dependencies are unmet.

## Dependencies

Suppose the API task has item ID `q1`. Make the client wait for it.

```sh
aip queue add feature --task "Use the new API" --after q1
```

Repeat `--after <id>` on add, edit or `aip run start` to require several
tasks or runs, even across repositories. All must merge and deliver.
The queue can take ready items farther down the list.

| What you see | What to do |
| --- | --- |
| `waiting` | Check whether a predecessor needs delivery or an answer. |
| `blocked` | Investigate a failed, cancelled or missing predecessor. |
| `run: null` after `aip run start` | The item is queued. Check `aip queue list` before submitting it again. |

Use `aip queue edit <item> --no-after` to clear dependencies.
Unknown IDs, self-links and cycles are refused. Tags propagate by default.
Use `--no-inherit-tags` for ordering only. Re-enabling `--inherit-tags`
propagates future changes. See [inheritance](tags.md#tags-of-tasks-with-after).

## Task links

Only `blocked_by` affects readiness. Use `parent` for a single parent,
`related` for a two-way association and `duplicates` for repeated work.

```sh
aip queue add feature --task "Docs" --link related:#12 --link blocked_by:#9
aip queue link <task> related <target>
aip queue unlink <task> related <target>
```

Editing with `--link` replaces **all** links. Use `--no-links` to clear them.
Use `--after` alone to change just blockers. Keep `--link` separate from
`--after` and `--parent`. Links follow the task into its run.

## Queue settings

```sh
aip queue settings --parallel 2 --skip-failed on
aip queue settings --filter-pipelines feature --filter-tags auth
```

| Flag | Effect |
| --- | --- |
| `--parallel <n>` | Set the slot count. |
| `--autopilot on\|off` | Keep an empty queue ready for new tasks. |
| `--auto-answer on\|off` | Answer eligible questions automatically. |
| `--autopilot-answer <text>` | Set the automatic reply. |
| `--default-autopilot-answer` | Restore the default reply. |
| `--skip-failed on\|off` | Release slots held by failed runs. |
| `--on-limit wait\|stop` | Choose how to handle a [usage limit](#usage-limit). |

### Take filter

Stop intake before changing filters. `--filter-pipelines` accepts any listed
pipeline. `--filter-tags` requires every listed tag. Separate values with commas
and use an empty string to clear a filter. **Run now**, returned runs and
frozen runs bypass this filter. Removing a project tag also removes it from
that project's filter.

### Autopilot

Normally the queue stops when it has no active runs or eligible tasks left.
Autopilot keeps listening and can start an idle queue. A pause or a stop
caused by an error still needs your attention.

### Answering questions

Auto-answer works independently of autopilot, only while the queue runs.
It replies up to three times in succession per group. Human review,
`human_only`, exhausted review rounds and outside-worktree changes require
a person. [Answer a question](runs.md#answering-a-specialist).

### Skip failed

With skip failed on, failed runs, conflicts and delivery errors release
their slots. `Skipped with a problem:` shows the ten most recent unresolved
runs. `aip queue dismiss <run-id>` hides an entry. Its state and dependents
remain unchanged. Fixing the issue lets the run take a slot again.

## When the queue stops

| Cause | Next action |
| --- | --- |
| Task cannot start | Fix its configuration or edit the task. |
| `failed` or `conflict` | Inspect the log and [retry the group](runs.md#retrying). |
| `apply_failed` | [Resolve delivery](../configuration/delivery.md#resolving-conflicts). |
| `needs_human` | Answer the group. Other slots keep working. |
| Network unavailable | Check [connectivity](../configuration/network.md). Groups wait for recovery. |

`aip queue start` acknowledges current problems and resumes intake. A new
problem can stop it again. Manual cancellation releases a slot.

### Observers

An eligible [observer](runs.md#observers) can take an incident while the
queue continues. Look for `repair` in the run list. Check the observer's
report if it hands the incident back to you.

### Usage limit

When aip recognizes a Claude subscription limit, it stops the queue and
holds new Claude steps until reset, even with skip failed enabled.

- `--on-limit wait` (default) resumes the step and queue after reset.
- `--on-limit stop` fails the group. Retry it and start the queue manually.

## Returning, pausing and freezing runs

### Returning a run

`aip queue return <run-id>` puts a failed or cancelled run first in line.
It keeps completed work and retries interrupted groups when selected.
You can move or postpone the returned item. **Removing a finished run's
item also [cleans its worktrees and internal refs](runs.md#cleaning-up).**

### Pausing a run

`aip run pause <run-id>` stops its agents and puts the unfinished run at
the back of the queue. It stays paused even on autopilot. Use
`aip queue run <item>` or **Continue** to resume it.

### Freezing

When priority work needs a slot, the most recently admitted eligible run
finishes its current step and yields the slot. Look for `frozen <run-id>`.
Frozen work resumes automatically ahead of ordinary tasks when capacity
returns. If no run can yield, the priority run can temporarily exceed the limit.

## Attachments

```sh
aip queue add feature --task "Fix the layout" --attach shot.png --attach spec.pdf
aip queue edit <item> --attach new.png --detach old.png
```

Use up to ten uniquely named files, 20 MB each. Attachments are fixed once
the run starts, including on return to the queue. See [storage](../configuration/attachments.md).

## Variants

Set `--variant <id>` on add or edit to use a configured pipeline variant.
For work already running, see [changing the variant](runs.md#changing-the-variant).

## Provider

Use `--provider <id>` to pin a provider for runtime chains.
`aip queue edit <item> --no-provider` clears the choice.
See [provider defaults](../configuration/providers.md#default-provider).

## Skipping steps

Repeat `--skip <step>` to omit several steps. On edit, the list replaces
previous choices. Use `--no-skips` to restore them. For active work,
see [skipping a step](runs.md#skipping-a-step).

## Global queue

With [`queue.scope: global`](../configuration/README.md#queue), enabled projects
share one order, capacity and stop policy. Queue controls apply globally.
Specify the destination repository when adding work. Global filters use tag
names across projects. Disabled projects stay out of selection.

## One task in several projects

```sh
aip queue add feature --task "Email field" --repo lib --repo web --chain --tag-all email --note web="Form in Settings.tsx"
```

Choose 2–20 repositories. Every project must support the pipeline, variant
and skipped steps. The command creates all items together or none.
`--chain` makes each task wait for the preceding project's delivery.
Omit it for independent tasks. Use `--tag-all` for a shared tag and
`--note <project>=<text>` for local instructions.
