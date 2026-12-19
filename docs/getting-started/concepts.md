# How aip works

Suppose you ask aip to fix a broken search filter. You choose a pipeline
and describe what should happen. The daemon queues the task and starts it
when a slot opens.

## The life of a task

1. **Start.** A [run](../usage/runs.md) captures your project and configuration
   when work starts. Edits made while the task waited are included.
2. **Work.** Each independent group gets a Git worktree. A planner can
   describe the failing case, a coder can fix it and a reviewer can check the result.
   The [pipeline](../configuration/pipelines.md) determines the order.
3. **Respond.** If a specialist asks whether an empty filter should show all
   results, your [answer](../usage/runs.md#answering-a-specialist) gives the next attempt that decision.
4. **Deliver.** The daemon merges each completed group into the run.
   [Delivery](../configuration/delivery.md) brings the changes to your repository.

## What stays untouched

While agents work, keep using your branch and index. A merged group can still
be waiting for delivery. The default local mode applies changes to your working
tree, where you can inspect and commit them. Check the delivery mode before
starting work if the project can commit, create a branch or push automatically.

## Terms

| Term | Where you see it |
| --- | --- |
| Task | An item in the [queue](../usage/queue.md) |
| Run | The execution of that task, including retries |
| Group | A part of a run that can be worked on independently |
| Step | One assignment in a pipeline |
| Attempt | One execution of a step, with its own log and token counts |
| [Specialist](../configuration/specialists.md) | A role with instructions, a model and permissions |
| [Runtime](../configuration/runtimes.md) | The agent CLI that executes the assignment |

## Who talks to whom

The terminal, [web panel](../web/README.md) and [MCP hosts](../hosts/mcp-tools.md)
talk to one [daemon](../usage/daemon.md). Closing a panel or stopping a watch
leaves the run active. Use [pause or cancel](../usage/runs.md#stopping-a-run)
to stop work.
