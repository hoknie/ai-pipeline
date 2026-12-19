# Queue in the web panel

Open **Queue** to see running work and waiting tasks. Use **+** in the
header to add a task. If the queue is running, choose **Postpone** to
keep a draft from starting immediately.

## Layout

**Queue controls** changes intake and parallelism. **Pause** leaves running
tasks active. **Take filter** selects eligible tasks by pipeline and tags.
The cards below show elapsed time and tokens.

When a task appears under "Skipped with a problem", open its run and inspect
the failed step. Dismissing the card only removes the notice.

## Task rows

| Goal | Action |
| --- | --- |
| Edit a waiting task | Click it or press Enter. |
| Reorder | Drag its handle or use `Alt+↑` / `Alt+↓`. Respect parents and blockers. |
| Hold a task in place | Toggle **Postpone**. |
| Start immediately | Choose **Run now**. Check any warning about dependencies or freezing. |
| Resume a paused run | Choose **Continue**. |

**Remove** on a finished run's returned task deletes the run's worktrees
and internal refs. [Check what cleanup preserves](../usage/runs.md#cleaning-up).

## The task form

Choose a pipeline and write the expected outcome. Use **Provider** to pin a
model provider for this task. Add tags, attachments or a variant as needed.
Choose **Add and continue** to enter another task.

### Links

In "Links", choose **Blocked by** to require delivery of another task.
Parent, related and duplicate links describe relationships. If **Run now**
shows "Dependencies are not met", inspect the listed tasks before overriding
the order. [Dependency rules](../usage/queue.md#dependencies)

### One task in several projects

Choose **In several projects**. Enter the shared request once and add
project-specific notes on the right. Use a chain when one project consumes
another's output. Check the order before submitting.
[Multi-project rules](../usage/queue.md#one-task-in-several-projects)

### The text editor

Each task or group has its own Markdown editor. Use headings for scope and
a checklist for acceptance criteria. Attach screenshots or logs separately.

## Runs out of line

Use **Return to the queue** to retry failed or cancelled groups later.
A paused run waits for **Continue**. A frozen run resumes automatically
when a slot opens. [Compare the three states](../usage/queue.md#returning-pausing-and-freezing-runs)

## Queue modes

Open "Queue settings" to change autopilot, automatic answers, failure
handling or usage-limit behavior. Autopilot keeps the queue listening.
Enable automatic answers separately. [All settings](../usage/queue.md#queue-settings)

## Global queue

In global mode, one queue controls intake across enabled projects.
Check the destination project on the task form.
[Configure queue scope](../configuration/README.md#queue)

## All projects

In project mode, each project has its own queue. **Start all** and
**Pause all** send separate requests. A failure in one project leaves the
other requests in effect. Open a project's queue to change its settings.
