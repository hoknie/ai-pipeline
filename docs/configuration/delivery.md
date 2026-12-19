# Get changes from a run

Check `aip run show <run-id>` first. A merged group is ready for delivery.
By default, local delivery happens automatically and leaves changes for you
to inspect with `git status --short` and `git diff`.

## Modes

| `delivery.mode` | Where the result goes | What to inspect |
| --- | --- | --- |
| `worktree` (local default) | Uncommitted changes, leaving your index intact | Working tree and new files |
| `commit` | One commit on the current or selected local branch | Commit and remaining local edits |
| `branch` | A separate `aip/<run-id>` branch | Branch diff or remote link |

<details>
<summary>Delivery settings in settings.yaml</summary>

```yaml
delivery:
  mode: worktree            # worktree | commit | branch
  auto: true                # deliver right after the run finishes
  push: false               # send the branch aip/<run-id> to the remote repository
  remote: origin            # the remote repository of the delivery
  base_branch: main         # server mode: the main branch runs start from
  keep: false               # keep worktrees and internal refs after delivery
  commit_message: |         # template for mode: commit
    {title}

    {groups}
  message_specialist: writer   # optional: this specialist writes the commit message
  resolver: writer          # optional: this specialist resolves delivery conflicts
  resolver_rounds: 1        # how many times to try to resolve a conflict, 1..10
  message_prompt: Write the message in English.   # appended to the task of the message author
  resolver_prompt: Keep the tests passing.        # appended to the task of the resolver
```

</details>

## Automatic and manual delivery

Set `delivery.auto: false` to review results before applying them.
During an active run, choose **Cancel auto delivery** in the panel to hold
this result for manual delivery.

```sh
aip run apply <run-id>            # all ready groups
aip run apply <run-id> login      # only these groups
```

You can apply ready groups separately. Each group is delivered once.
If a group shows `apply_failed`, read its error, fix the cause and retry
`aip run apply`. Check [how this affects dependent tasks](../usage/queue.md#when-a-task-sees-the-previous-result).

## Settings for one task

| Where | Mode | Auto delivery |
|---|---|---|
| `aip run start`, `aip queue add`, `aip queue edit` | `--delivery-mode <mode>` | `--auto-deliver`, `--no-auto-deliver` |
| `aip queue edit`, back to the setting's value | `--default-delivery-mode` | `--default-auto-deliver` |
| MCP tools | `deliveryMode` | `autoDeliver` |
| The panel's [task form](../web/queue.md#the-task-form) | "Delivery mode" | "Auto delivery" |

Unset values come from project settings at startup. To review a task
manually, add `--no-auto-deliver` when submitting it.

### Commit to a local branch

An automatic local `commit` task can target another branch. If the target is free,
aip updates its tip without switching your current branch. The operation does not push.

```sh
aip queue add feature --task "Update profile" --auto-deliver --delivery-mode commit --delivery-branch feature/profile --delivery-branch-strategy existing
aip queue add feature --task "Add profile" --auto-deliver --delivery-mode commit --delivery-branch feature/new --delivery-branch-strategy create
```

- `existing` requires a branch descending from the run's source commit.
- `create` requires an unused name. The new branch starts at the source
  branch's current tip, which must still descend from that commit.
- A target checked out in another worktree is refused. Release it there
  before retrying. A target checked out here uses the [local safeguards](#safety).

Use both flags on `aip run start`, `aip queue add` or `aip queue edit`.
Clear the target with `aip queue edit <item> --clear-delivery-branch`.
In MCP and IPC use `deliveryBranch: {name, strategy}`, or `null` to clear it
on edit. For multiple projects the strategy must work everywhere. The
daemon checks again when the queued task starts.

Retry failed automatic delivery with `aip run apply` while auto delivery
is enabled. Cancelling auto delivery discards the target for a later
manual apply. Neither `--force` nor a resolver can override target conflicts.

## Safety

**Worktree mode.** A three-way merge keeps independent edits, including
changes made while agents worked. A conflict leaves files unchanged unless
you choose a resolver or force delivery.

**Commit mode.** Unrelated staged, unstaged and untracked files keep their
state. If a run path already contains local edits or an untracked or ignored
file, delivery names the path and stops. Save those edits before retrying.
This includes edits present in the [starting snapshot](README.md#workspace).
Paths copied by `workspace.include` stay outside the commit.

**Interrupted delivery.** Retry the original run on the branch where
delivery started. The daemon uses its saved record to finish pending work
without making another commit. It preserves later edits and respects other
Git processes' index locks. A pending recovery can block another delivery.

## Resolving conflicts

1. Inspect the named files. To handle conflicts yourself, save your edits
   and retry. **`--force` leaves conflict markers** and skips commit creation.
2. To delegate, set `delivery.resolver`. The specialist works on a separate
   snapshot with conflict markers and receives the task, group summaries
   and conflicting paths.
3. A clean `done` result triggers delivery. A failure or concurrent edit
   can require another attempt, up to `resolver_rounds` (1–10).

Example resolver specialist

```yaml
# aip/specialists/resolver.yaml
name: Resolver
prompt: |
  The files contain git conflict markers. Resolve every conflict so that both
  the user's edits and the changes from the task are kept. Remove all markers
  and run the project checks.
  Task: %s
```

## Commit messages

In `commit` mode, `commit_message` can use `{title}`, `{task}`, `{run}`,
`{number}`, `{pipeline}` and `{groups}`. The title comes from the only group
or the task's first line. `{workflow}` is an alias for `{pipeline}`.

Set `message_specialist` to generate a message from the task and changed
files. The template is the fallback if generation fails.

```yaml
delivery:
  mode: commit
  message_specialist: writer
  commit_message: 'chore(AIP-{number}): {title}'   # used if the specialist fails
  message_prompt: |
    The message is exactly one line, no body and no trailers:
    <type>(AIP-<task number>): <what changed>
    type is a Conventional Commits type: feat, fix, docs, refactor, test, chore.
    The description is short, lowercase, a verb in the third person present
    tense: "updates the docs", "fixes the crash". No final period.
```

`message_prompt` is appended to the task of `message_specialist`, and `resolver_prompt` to the task of the `resolver`.

## Server mode

On a [server](server.md) the clone of the project is not a workplace: its working tree belongs to nobody, so a run delivers a branch and you apply it on your machine.

- `delivery.mode` is `branch`; `worktree` and `commit` are errors in the settings, in a task and in a delivery request. `aip config check` warns that `workspace.base` is ignored.
- Before every run the daemon fetches `remote` and starts the run from `<remote>/<base_branch>`, so it sees what colleagues pushed. `base_branch` defaults to the branch the `HEAD` of `remote` points to. If the fetch fails, the run is not created and the task stays in the queue with the git error.
- `push` (default `true` on a server, `false` locally) sends `aip/<run-id>` to `remote` after the branch is made, with the git credentials of the daemon's OS user. Nothing is forced and no other branch is touched.
- If the branch name is taken by another history, or there is no access, the delivery is `push_failed` with the git reason. The local branch stays, and the run keeps its place in the queue as after `apply_failed`. Fix the cause and press «Retry push» in the panel; only the push is repeated.
- Once sent, `aip run show` and the panel's delivery badge name the remote branch and, for GitHub, GitLab and Bitbucket, link to it.

Give the daemon's OS user a deploy key or a bot account that may create `aip/*` branches, and nothing more: it writes to every project of the server. Protect the main branch on the host so that only a reviewed pull request changes it, and let the host delete merged `aip/*` branches.

### Applying on your machine

With a [server profile](server.md#from-your-machine), in a clone of the project that has a remote with the same address as the server's `remote`:

```sh
aip run apply <run-id>                 # the changes land in the working tree, uncommitted
aip run apply <run-id> --mode commit   # or as one commit with your git identity
aip run apply <run-id> --force         # with conflict markers, like a local delivery
```

The command fetches `aip/<run-id>` and delivers it with the same [safety](#safety) as a local delivery. Groups cannot be named, and a run whose branch is not in the remote repository (`push_failed`) is refused. Only after success the server is told, and the [journal](server.md#audit-journal) records `run.apply` by you; a refusal changes nothing there.

## Cleanup

After all ready groups are delivered, the worktrees and internal refs are removed; logs and history stay. `keep: true` turns the cleanup off, and [`aip run clean`](../usage/runs.md#cleaning-up) removes them by hand.

A failed or cancelled delivery step (`_message`, `_resolve`) is repeated through `aip run apply`.

Commands can also run after delivery, see [Pipeline actions](actions.md). With a failed action after delivery the result stays delivered and the cleanup waits.
