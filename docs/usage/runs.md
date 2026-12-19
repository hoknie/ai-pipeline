# Run a task

```sh
aip run start feature --task "Add a test for an empty search"
aip run watch
```

If work stops, run `aip run show <run-id>`. Use the group name from that
output to inspect the last attempt with `aip group show <run-id> <group>`.

| What you see | Next action |
| --- | --- |
| A queue position instead of a run ID | [Check the queue](queue.md#when-the-queue-stops). |
| `needs_human` | [Answer the group](#answering-a-specialist). |
| `failed` or `conflict` | Fix the cause, then [retry](#retrying). |
| `waiting` | [Check capacity, network and limits](#group-statuses). |
| `merged` but your files have not changed | [Check delivery](#getting-the-result). |
| `apply_failed` | [Resolve the delivery conflict](../configuration/delivery.md#resolving-conflicts). |

## Starting a task

`aip run start` adds work to the [queue](queue.md) and starts a stopped queue.
The snapshot includes your working tree **when the task starts**, including
uncommitted edits under the [workspace policy](../configuration/README.md#workspace).

For independent changes, put a list of `{title, task}` entries in a file and
run `aip run start feature --groups groups.yaml`. Each group gets its own worktree.
Use [dependencies](queue.md#dependencies) for work that must run in order.

| Customize this task | Flags |
| --- | --- |
| Identify it | `--title`, [`--tag` or `--parent`](tags.md) |
| Supply files | [`--attach`](queue.md#attachments) |
| Choose execution | [`--provider`](queue.md#provider), [`--variant`](queue.md#variants), [`--skip`](queue.md#skipping-steps) |
| Control delivery | [`--auto-deliver`, `--no-auto-deliver`, `--delivery-mode`](../configuration/delivery.md#settings-for-one-task) |

## Following a run

```sh
aip run list
aip run show <run-id>
aip run watch <run-id>
aip group show <run-id> <group>
```

- **List** finds IDs. On a server, use `--mine` or `--author <email>`.
- **Show** reports each group, step progress, working changes and system stages.
  A waiting group's note explains the delay.
- **Watch** refreshes the display. Ctrl+C exits the watch and leaves work running.
- **Group show** gives you attempts, tokens, changed files, feedback and recent log lines.

For automation, use `aip run show <run-id> --json` or `aip events --json`.
The event stream starts with a snapshot. For timing and evidence, see
[attempt observations](../attempt-observations.md). The [web panel](../web/runs.md)
also shows questions and artifacts.

## Answering a specialist

Read the question in the group view. Give a concrete decision.

```sh
aip group answer <run-id> <group> "Use the existing session table"
```

The step resumes in its session when supported. For a set of
[questions](../configuration/pipelines.md#questions), answer each part.
A protected human checkpoint requires a person even when
[automatic answers](queue.md#answering-questions) are enabled.

## Retrying

```sh
aip group retry <run-id> <group>
```

Retry continues a failed or cancelled step, or retries the merge after a
conflict. It keeps completed steps and refreshes
[permissions](../configuration/permissions.md#refreshing-permissions).
To schedule a retry later, [return the run to the queue](queue.md#returning-a-run).

### Retry with the current configuration

If the model name was wrong, fixing the config alone leaves the running
snapshot unchanged. To pick up the correction, run

```sh
aip group retry <run-id> <group> --refresh-config
```

This replaces the definitions of **all matching specialists** for future steps
in **all groups** of the run. Missing specialists keep their previous definitions.
The pipeline, step prompts, delivery settings and skips stay fixed. Invalid
configuration aborts the refresh and the retry.

### Chain models that follow a provider role

A [provider role](../configuration/providers.md) resolves to a model when the
configuration loads. An ordinary retry keeps that model. Refresh the configuration
to use a changed mapping on future chain selections. Explicit model IDs stay fixed.

## Stopping a run

| Intent | Command |
| --- | --- |
| Pause work for later | `aip run pause <run-id>` |
| Cancel one group | `aip group cancel <run-id> <group>` |
| Cancel all work, including an observer repair | `aip run cancel <run-id>` |
| Stop taking new tasks while current work finishes | `aip queue pause` |

Resume a [paused run](queue.md#pausing-a-run) with **Continue** or
`aip queue run <item>`. Cancelling leaves worktrees available for inspection
and [retry](#retrying).

## Getting the result

**Merged** means the group is ready inside the run. **Delivered** means
aip has applied the configured delivery mode.

1. Check the delivery state with `aip run show <run-id>`.
2. For pending manual delivery, run `aip run apply <run-id>`. Append group
   names to deliver a subset. Use apply again for a failed delivery step.
3. With default local delivery, check `git status --short` and `git diff`.
   Review new files separately before committing.

For commits, branches, remote clones and conflict handling, see
[delivery](../configuration/delivery.md).

## Cleaning up

`aip run clean` lists eligible finished runs. **Cleanup removes the worktrees
and internal refs needed to resume work.** Check the result first.

```sh
aip run clean <run-id>
```

Add `--all` to delete the `aip/<run-id>` branch too. The run record, logs,
artifacts and [patch](../web/http-api.md#the-patch-of-a-run) remain available.

## Changing a run in progress

### Skipping a step

`aip run skip <run-id> review` skips review across the run.
Add `--off` to restore the step. Skipping a running step stops it without
committing. Check the partial changes left in the group worktree.

### Changing the variant

`aip run variant <run-id> strong` selects a pipeline variant. Use `default`
to return to the base definition. Running steps whose definitions change
restart in new sessions. Check partial edits before switching.

### Changing the provider

`aip run provider <run-id> openai` changes provider selection for chains.
Use `--none` to clear it. A running step restarts when its selected chain
item changes. Steps with explicit runtime and model continue. To change the
chain definitions themselves, [refresh the configuration](#retry-with-the-current-configuration).

## Artifacts

Specialists publish reports, logs and build outputs with `swarm_artifact`
before reporting. Find them on the group's **Artifacts** tab. They stay
outside the delivered diff.

| Input | Limit |
| --- | --- |
| `content` | 1 MiB of text |
| `path` | 16 MiB, inside the group worktree. Symlinks cannot escape it. |
| `file_name` | Plain name, up to 200 characters |
| Per group | 200 artifacts |

Reusing a file name in one attempt replaces the artifact. Later attempts
keep their own copies.

### Saving intermediate progress

Publish `checkpoint.md` with `content` of up to 12,000 characters. Include
confirmed facts, file references, decisions, open questions and next steps.
Replace it as work proceeds. A checkpoint leaves the step running.

A later attempt of the same run, group, step and specialist receives the
latest available checkpoint under **Saved progress**, even if its CLI session
is unavailable. Verify notes against current files and human decisions.
The final `swarm_report` still needs the complete result.

## Observers

Observers are off by default. When enabled, they can try to resolve eligible
questions, failed steps, merge conflicts and delivery failures. Look for
`repair` while an observer works or waits for capacity.

A repair is scoped to one task. Human-only questions, manual cancellations
and usage limits stay outside automatic repair. Delivery conflicts are
handled in a separate copy. Inspect the report if the observer gives up.

The default repair window allows five starts in ten minutes. A runtime
usage limit interrupts the attempt without charging a repair. Turning
observers off prevents new repairs. To stop an active repair, cancel the run.
See [observer controls](../web/http-api.md#observers).

## Lessons from earlier runs

`aip run lessons <run-id>` shows patterns across the repository's last 50
finished runs, including failed deliveries, outside changes, denied tools
and rejected results. Use `--json` for automation. Verify each pattern
against the current task before acting on it.

## Probes of another harness

`aip run probe <run-id> --harness full` repeats the original task on its
base commit with another harness. Omit `--harness` to use the alternative.
A probe consumes model resources and requires manual delivery. For a
budgeted comparison of variants, see [contrast probes](probes.md).

## Run states

Use `finished` in JSON to check completion. A question can put a run in
`needs_human` while other groups work. A returned run can show `queued`
with `finished: true` until picked up. `queueItem` identifies its queue entry.

| State | Meaning |
| --- | --- |
| `active` | Work in progress |
| `needs_human` | At least one group or system step needs an answer |
| `repair` | Observer repair pending or in progress |
| `queued` | Returned for retry |
| `paused` / `frozen` | [Manual pause or automatic preemption](queue.md#returning-pausing-and-freezing-runs) |
| `finished` | Work complete |
| `failed` | Split, work or delivery failed |
| `cancelled` | Cancelled, even if a failure also occurred |

## Group statuses

Groups normally move from `queued` to `running`, then `merging` and `merged`.
A group can also be `paused`, `frozen`, `cancelled`, in `conflict`, `failed`
or `needs_human`. For `waiting`, read the reason.

| Reason | Check |
| --- | --- |
| `specialist` | [Specialist limit](../configuration/specialists.md#limits) |
| `capacity` | [Repository limit](../configuration/README.md#max) |
| `limit` | [Subscription reset](queue.md#usage-limit) |
| `network` | [Connectivity](../configuration/network.md) |

### Network

While the network is down, agents already running can continue and command
actions can run. New agents wait. Check the group note for a retry time
or the network problem.
