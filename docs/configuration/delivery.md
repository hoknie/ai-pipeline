# Delivery

Delivery brings the merged result of a run to you. By default it happens by itself when the run finishes, and the changes appear in your working tree as uncommitted changes, ready for `git diff`.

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

## Modes

- `worktree` (the default) puts the changes in your working tree as uncommitted changes and leaves the index alone.
- `commit`, without a target branch, puts the changes in the working tree and makes one commit on the current branch, with the run's files only. Your other uncommitted edits are not touched,
  and the index keeps them staged on top of the new commit: unrelated staged, unstaged and untracked files survive together with the staged/unstaged split of every file. Delivery refuses
  when a run file itself has staged or unstaged changes, or exists untracked or ignored; the answer names the files. A file you edit after the delivery has checked your working tree is
  refused by name as well and stays unstaged. A working file whose content is not the state before the delivery is kept and named, even when it happens to hold exactly the run result:
  nothing proves whether your edit or a checkout that could not run wrote it, so it is never replaced from the commit. A checkout Git refused is never recorded as done: a retry of that
  delivery treats a staged entry and a working file that hold exactly the run result as yours too, names those files and leaves them, HEAD and the whole index as they are, until you bring
  them back to the state before the delivery. A stop between the moment the delivered entries reach
  your index and their record leaves the delivery's own index lock behind: that lock proves no Git
  process wrote the index after the stop, so a retry finishes the delivery with its single commit;
  without the lock the same entries are treated as yours, named and left until you bring them back.
   A stop right after that record, while the lock is not released yet, leaves the same lock: it
   proves the index is exactly the delivery's, so the retry finishes the delivery without a manual
   step, and a lock of any other Git process is respected until that process ends.
  A checkout that did run is proven by the delivery's own record, not by the content of the files:
  a delivery stopped between that checkout and the
  branch update is finished by a retry with its single commit and no manual step, while your
  unrelated staged and unstaged files stay as they are. A run file you stage while the delivery is
  running is yours too: the delivery refuses by name and leaves that entry and the file exactly as
  you staged them, with HEAD and the whole index unchanged, until you bring them back. A
  directory in the place of a delivered path is your own state: it
  is named and kept, and a retry does not replace it. Repeating a finished
  delivery never makes a second commit and leaves your index and files alone, including a run file you brought back to its old content and staged; an interrupted delivery is finished with
  its single commit, and only paths that still hold the content from before it are brought to the new HEAD, the executable bit included. While an interrupted delivery of another run is
  still pending in the repository, a delivery of a different run is refused with the request to retry that exact delivery first; the pending journal and its `workspace.include` paths stay
  untouched. The `workspace.include` paths are written after the branch is updated and never join the commit; a retry finishes them without a second commit and leaves an include path that
  already holds the run content alone. A finished delivery is remembered: repeating it after you moved an include path back to its old content writes nothing, and later deliveries of
  other runs do not make it forgotten. An interrupted delivery is finished only on the branch it prepared on; on another branch the retry is refused and leaves that checkout, its index, its
  files and the record alone.
- `branch` creates an `aip/<run-id>` branch with the result and leaves the working tree alone.

For a local task with automatic delivery in `commit` mode, an optional target
branch directs the delivery commit to a selected local branch. A free branch is
updated without checking it out. Choose an existing branch (`existing`) or explicitly request a new one
(`create`). Without a target, `commit` keeps its usual current-branch behavior.
The target is not available for manual delivery except when retrying a failed
automatic delivery. It is unavailable for other modes and server mode; it is
separate from the `branch` delivery mode and does not push a branch.

An existing target must descend from the source commit recorded when the run
started. If it is checked out in the task's working repository, delivery updates
HEAD, the index and the working files together as one protected step: a checkout
writes the delivered files through a temporary index, never your own one, and its
entries reach your index under the index lock with a check that repeats after the
lock is taken. Unrelated staged, unstaged and
untracked files stay untouched and are not included in the commit; staged entries
remain staged on top of the new commit with their staged/unstaged split. Delivery
refuses when a file being replaced has staged or unstaged changes, when either
side of a rename of the run has local changes, or when an untracked or ignored
path would be overwritten, and the answer names those files. A run file you stage
between the overlap check and the checkout is yours too: the delivery refuses by
name and leaves that entry and the file staged, with the branch and HEAD
unchanged, instead of absorbing them into the branch move. Local edits to files
being replaced, including unstaged deletions, are a conflict refusal naming the
files; no conflict markers are written, even with `--force`. Save those edits and
retry `aip run apply`. A delivery to the target interrupted after its checkout is
finished by a retry of the same delivery: the temporary index proves the checkout
ran, and the entries then reach your index under the lock; an interrupted install
is proven by the delivery's own index lock and finished by its own retry, while
your unrelated staged and unstaged files stay as they are. When the recovery or a retry finishes such a delivery, it removes the index lock of its own stop, so your Git is never blocked by a dead delivery; a lock of another Git process is respected.
A branch checked out in another worktree is refused with that worktree's path:
release the branch there before retrying. This also applies when the same branch
is checked out both locally and in another worktree, or the other registered
worktree is unavailable. That worktree is never modified.
`existing` never creates a missing branch; `create` never overwrites one.
A new target starts from
the current tip of the run's source branch, which must still exist and descend
from that source commit; the new branch is created only when delivery succeeds.
Conflicts, an occupied branch or a concurrent update leave the target unchanged
and allow a retry. A configured `resolver` is not used for target-branch
conflicts, and `--force` cannot write conflict markers to a target branch. If auto
delivery is cancelled, a later manual delivery uses the usual current branch,
not the saved target. An unsuccessful automatic delivery can be retried with
`aip run apply` while auto delivery remains enabled.

In [server mode](server.md#authors-and-commits) only `branch` is allowed, see [Server mode](#server-mode); its commit is by the person whose task it was.

In `commit` mode with the `working_tree` [base](README.md#workspace), a run file that still has uncommitted edits when delivery runs is refused and named: the commit never includes your edits. Commit them first, deliver with `workspace.base: head`, or use `worktree` mode.

## Automatic and manual delivery

`auto` (default `true`) delivers right after the run finishes, with no command. With `auto: false`, delivery happens only through `aip run apply` or the `swarm_apply` tool, and the run frees its [queue place](../usage/queue.md#running-the-queue) as soon as it finishes.

```sh
aip run apply <run-id>            # all ready groups
aip run apply <run-id> login      # only these groups
```

While a run is still going, the panel's run header can switch its automatic delivery off with «Cancel auto delivery»; the result then waits for manual delivery.

Ready groups can be delivered in parts, and a group cannot be delivered twice. If delivery is refused, the group gets `apply_failed` with the reason, and you can repeat `aip run apply`. After you merged a result by hand, `aip run mark-delivered` marks the groups as delivered and applies nothing.

## Settings for one task

| Where | Mode | Auto delivery |
|---|---|---|
| `aip run start`, `aip queue add`, `aip queue edit` | `--delivery-mode <mode>` | `--auto-deliver`, `--no-auto-deliver` |
| `aip queue edit`, back to the setting's value | `--default-delivery-mode` | `--default-auto-deliver` |
| MCP tools | `deliveryMode` | `autoDeliver` |
| The panel's [task form](../web/queue.md#the-task-form) | "Delivery mode" | "Auto delivery" |

A task without a value takes `delivery.mode` and `delivery.auto` at the moment it starts. The panel's [queue modes](../web/queue.md#queue-modes) change the settings themselves.

For an automatically delivered `commit` task, MCP and IPC accept
`deliveryBranch: {name: "feature/profile", strategy: "existing"}` to use an
existing local branch, or `deliveryBranch: {name: "feature/new", strategy: "create"}`
to create a new one at delivery. Editing a queued task accepts
`deliveryBranch: null` to clear the target; omitting it keeps the old value.
The CLI takes `--delivery-branch <name>` together with
`--delivery-branch-strategy <existing|create>` on `aip run start`, `aip queue add`
and `aip queue edit`. To clear a queued task's target, use
`aip queue edit <item> --clear-delivery-branch` instead of the pair.

```sh
aip queue add feature --task "Update profile" --auto-deliver --delivery-mode commit --delivery-branch feature/profile --delivery-branch-strategy existing
aip queue add feature --task "Add profile" --auto-deliver --delivery-mode commit --delivery-branch feature/new --delivery-branch-strategy create
```

For several `--repo` arguments the same name and strategy apply to every project;
each must satisfy the strategy or the entire request is refused. The effective
delivery settings and branch existence are checked again when a queued task starts.

## Safety

Without a target branch, the run's changes are merged with the current content of your working tree, including uncommitted edits, using a three-way merge.

- If you edited other places in the same files, your edits stay together with the run's changes.
- If the merge conflicts and `resolver` is not set, delivery changes nothing and lists the files.
- New commits on your branch made after the run started do not interfere.
- `--force` (`force: true`) applies the changes and leaves the conflict markers in place. No commit is created in `commit` mode then.

## Resolving conflicts

With `resolver` set, `aip` resolves a delivery conflict with a step of this specialist.

1. `aip` snapshots your current working tree and applies the run's changes to the snapshot with conflict markers in a separate worktree.
2. The specialist gets the task, the group summaries and the list of conflicting files.
3. After its `done` with no markers left, the result is delivered by itself.

If the specialist fails, or you change the same lines again while it works, the attempt is repeated from a new snapshot until `resolver_rounds` is used up. Then the groups get `apply_failed` and the working tree stays unchanged. The resolver's state is visible in `aip run list` and on the [`System:` line](../usage/runs.md#following-a-run).

An example specialist:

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

`commit_message` is the template for `commit` mode, with these substitutions:

- `{title}` is the title of the only group, or the first line of the task;
- `{task}` is the task text;
- `{run}` is the run identifier;
- `{number}` is the task number;
- `{pipeline}` is the pipeline name (`{workflow}`, the name used before, means the same);
- `{groups}` is the list of groups with their results.

With `message_specialist`, this specialist writes the message before the commit, from the task number, the task, the group summaries and the list of changed files. If it fails, the template is used.

For a one-line message `feat(AIP-312): updates the docs`:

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
