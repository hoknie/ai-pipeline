# Bounded review cycles

## Alternate specialist for one implementation unit

To authorize a bounded repair, add `unitEscalation` to an authenticated new
`run` (or `queue_add`) that already has `implementationProgress` in `enforce`
mode, a unit assignment, progress observations and bounded implementation
continuation with a v1 continuation envelope. Example creation fields:

```json
{
  "implementationProgress": { "v": 1, "mode": "enforce" },
  "unitEscalation": {
    "v": 1,
    "candidates": ["strong", "backup"],
    "maxPerUnit": 1,
    "maxPerStep": 2,
    "returnPolicy": "after_repair"
  }
}
```

Supply specialist slugs in preference order, or replace `candidates` with
`"useReviewSpecialist": true` to use the assigned cycle's `escalation_specialist`.
Choose exactly one source. Both limits are required nonnegative safe integers;
zero forbids escalation at that level. Existing time, token and review limits
still apply. The new run freezes the candidate definitions, their runtime chains,
the original step's permissions and both limits. A refresh can restrict a
future launch but cannot expand this list or budget. The original assignment
returns after repair, no later than unit handoff. Omit `unitEscalation` to keep
the ordinary assignment, including on a run with progress enforcement.

For bounded Claude repair, a named chain item can refer to the account already
configured for the standard CLI, but cannot switch its login. If more than one
provider declares an enabled Claude CLI access without an explicit endpoint, the daemon
refuses the repair and preserves the work. A provider pin, different models or
CLI arguments do not distinguish those accounts. Use an unambiguous configured
route; bounded repair does not apply provider-specific endpoint, command or
argument overrides.

Read the initiating or repair attempt with `aip observations RUN --group GROUP
--attempt SEQ --json`. The optional `escalation` field distinguishes the requested
model/provider from the effective assignment at physical process start. A claim
alone does not populate `actualModel` or `actualProvider`. `budgetDelta` counts
the repair admission and reports its tokens and elapsed milliseconds, not other
attempts in the unit. `null` means unknown, not free. A refusal before admission
shows zero attempts and no actual assignment.

## Sequential implementation units (explicit opt-in)

An authenticated new `run` may supply `unitPlan: {v: 1, stepId: "code"}`
instead of `singleUnit`. It also needs `implementationContinuation`, a v1
continuation envelope, a preceding read-only planner and a frozen verification
catalog with target checks and the mandatory final `npm run check`. These are
creation-only choices; configuration refresh does not enable them for old runs.
The ordinary pipeline and single-unit mode remain unchanged without this field.

The planner receives canonical `sourceRef` and requirement addresses in its input.
It submits a separate `plan` in its ordinary report, with `v: 1`, a new `revision`,
`parentRevision` (null initially), `sourceRef`, ordered `units` and `finalCheckIds`.
Each unit has stable `id`, `unitRevision`, `goal`, nonempty `scope` and `criteria`,
`requirementRefs`, `findingRefs`, backward-only `dependsOn`, and nonempty target
`checkIds` from that catalog. All supplied obligations must remain covered.
Duplicate IDs, foreign references, cycles, forward dependencies and stale parents
reject the entire proposal. Markdown and `strategy.slices` are never executable.
Structural validity does not establish semantic completeness: ordinary review is
still responsible for that judgement.

Only one unit owns the existing group worktree. A unit's `done` report must cite
fresh target receipts for every required ID; the next unit waits for physical
writer exit and the acknowledged git handoff. Intermediate units cannot merge or
deliver the group. After the final handoff the daemon uses the supervised check
executor for final checks on the accepted tree, without starting another agent.
A failed final gate is retried explicitly from the remaining step budget, not by
rerunning accepted units. Review and QA follow only after final verification.

Replanning is a new revision at a writer-free boundary. Stable IDs, requirements,
open finding IDs, earlier handoffs and consumed budgets are retained. Evidence is
not relabelled for a new revision: this implementation conservatively rechecks
all units after replanning. The selected group's existing run page shows waiting,
active, checking, accepted and blocked states; no global plan editor is added.

Enable a managed review cycle in a pipeline's `on_reject.review`. New starter
configurations include it. Existing installed files and saved run snapshots are
left as they are: upgrade the code and opt in for future runs when you are ready.
Do not refresh or restart an existing run just to enable the protocol.

For a project that uses `npm run check`, the pipeline file can contain:

```yaml
steps:
  - { id: plan, specialist: planner }
  - { id: code, specialist: coder }
  - id: review
    specialist: reviewer
    on_reject:
      goto: code
      max_rounds: 5
      review:
        stagnant_rounds: 2
        recovery_step: plan
        escalation_specialist: coder-strong
        required_checks: [npm run check]
```

Define `planner`, `coder`, `reviewer` and `coder-strong` as
[specialists](specialists.md). The stronger specialist uses its own permissions,
runtime and model or runtime chain from the run snapshot; the product does not
choose a model vendor for you. Omit `escalation_specialist` to keep the same coder.

| Field | Meaning |
|---|---|
| `stagnant_rounds` | Consecutive revisions without a verified closure of any previous blocking ID; 1–10, default 2 |
| `recovery_step` | Optional planning step earlier than `goto`; without it, stagnation asks a person |
| `escalation_specialist` | Optional existing specialist used at `goto` after recovery; requires `recovery_step` |
| `required_checks` | Up to 50 distinct project gate commands that must be reported passed after the final edit; default empty |

`review: {}` enables the protocol with defaults. Managed cycles cannot share any
participant step: each reviewer, `goto` implementation and optional recovery step
belongs to only one cycle. In particular, a reviewer cannot also implement another
managed cycle. A variant or explicit skip cannot remove the implementation
or recovery step while retaining its managed reviewer. The pipeline form preserves
the policy on unrelated edits and follows a recovery step's rename; use its source
editor to configure the policy.

## Work and acceptance

The planner divides the full technical scope into sequential slices with acceptance
criteria. The coder works through them within one attempt. A partial slice is a
progress update, not a completed handoff. After a finding, repair the common
invariant across affected paths: for example, preserve presence, type and exact
value on unrelated form edits, and change only the explicitly edited field. Cover
null, missing, blank and wrong-type values in one regression matrix instead of
waiting for separate reviews of each value.

Run targeted regressions while editing. Before handoff, run the project's mandatory
gate after the last change and provide its results. Reviewers inspect those results,
verify closures and investigate regressions from the repair. Repeat broad audits or
full test suites when a new change or concrete unresolved concern warrants it.
Manual acceptance stays with the person.

## Structured reports

The agent receives the role and the current handoff in its input. The same optional
fields are accepted by `swarm_report` and the `report` IPC request:

- Reviewer: `review: { findings, resolved }`. Each open finding has `id`,
  `severity` (`blocker`, `major`, `minor`), `file`, `scenario`, `expected`,
  `evidence`, `origin` (`initial`, `missed`, `regression`) and `reason`.
  A closure is `{ id, evidence }`. Keep the full open list and stable IDs.
  New findings after the first review explain an earlier omission or a regression;
  reopened IDs are regressions. A previous ID cannot silently disappear or become
  nonblocking instead of being closed. Only blocker/major findings reject work.
- Coder: `implementation: { files, resolutions, checks }`. A resolution is
  `{ id, change, tests }` for each open blocking ID. A check is
  `{ command, result: "passed" | "failed", evidence }`. A do-nothing revision with
  blocking findings or a missing/failed required gate cannot report `done`.
- Recovery planner: `strategy: { summary, slices: [{ title, acceptance }] }`.
  Diagnose the failed approach and propose a concrete different one without
  dropping requirements. These are sequential work slices, not new queue tasks.

Lists contain at most 50 items, text fields at most 2000 Unicode characters and IDs
at most 80. Text and evidence cannot be blank; IDs within a list must be unique.
The three report roles are mutually exclusive. A real external blocker can still
be reported through `needs_human` using ordinary feedback/questions without a
structured handoff; a question
cannot replace or erase the open finding ledger. The checks are agent-reported evidence, which
the reviewer must assess; the daemon does not independently execute these commands.

### Opt-in verification receipts

New run snapshots may explicitly set `on_reject.review.verification` to a versioned
catalog: `{ v: 1, revision, checks }`. Each catalog check specifies `id`, `command`,
`scope: final`, `source`, definition `revision`, exact `argv` array and canonical
`cwd`. Every `required_checks` string must match exactly one final catalog entry;
duplicate IDs, ambiguous commands and unsupported policy versions are errors.
Without this policy the existing text checks keep their original meaning.

With the policy, an implementer supplies `checks: [{ receiptId }]`, not its own
result or evidence. The daemon resolves a complete set in the same run, group,
step, unit, attempt, generation and revision. Only fresh final receipts with intact,
complete protected logs count. Reader projections expose `command`, `result` and
`evidence` from verified records without replacing the original references.
Files and finding resolutions retain their existing format.
The attempt history view exposes these historical fields in `resolvedChecks`,
separately from `implementation.checks` references. Its `freshness: unknown`
explicitly means a history read has not rechecked current inputs or log integrity.

An historical `passed` records what happened then, not whether it applies now.
Changes after a check can make that receipt stale; missing input or log facts make
its applicability unknown. Both prevent acceptance, without rewriting history.
The daemon rechecks facts at each use, including after the handoff commit; it does
not transfer target evidence onto a new HEAD. Config refresh never enables this
policy in an existing snapshot. The catalog and its required command list are
copied into creation-only run metadata; config refresh and variant changes cannot
add, remove or replace that opt-in. Missing metadata remains legacy after reopen.
This protocol supplies no command runner: keep it
disabled in working runs until a trusted producer and the complete protocol exist.

## Changing strategy and stopping

The first rejection establishes the baseline. Two unsuccessful revisions then
trigger one recovery. After recovery the coder receives the revised slices and,
when configured, uses the stronger specialist. Two more stagnant revisions require
a person. Closing a previous blocking ID resets the stagnation streak; adding or
renaming findings does not demonstrate progress. `max_rounds` counts all rejections
and permits that many automatic returns: exceeding it stops before any recovery.

The stop is marked `review_cycle`. The queue autopilot and observers cannot answer,
retry or cancel it to extend the budget, including while an observer repairs another
group. Returning the task to observers does not remove the protection. A person
sees the reason and current findings and may explicitly authorize another attempt,
choose a new approach, or revise the scope. An answer does not reset the counters.

## Context and history

Each participant has a separate conversation scoped to its run, group and step.
Waiting for the other role is an orchestrator state, not a live agent process or a
reserved pool slot. A compatible continuation reuses the exact conversation and
private CLI state, including after a daemon restart. A new specialist, runtime,
provider, model, variant options or unavailable private state requires a new
conversation and full input. An adapter that cannot verify exact restoration also
receives full input, never a delta addressed to an unverified conversation.
Recovery's stronger specialist uses its own chain, never the old coder's
conversation. Explicit
retry/restart commands retain their own resume/new-session semantics; managed
handoff does not override them.

A new conversation receives the task, role rules, latest completed summary of each
step, current findings, implementation evidence, strategy and accepted human
decisions. An exact continuation receives a compact role-specific handoff instead:
the coder receives the current finding list with reproducible scenario, expected
behaviour and evidence, not its own previous checks; the reviewer receives the new
implementation's files, resolutions and checks. Keep summary and feedback brief;
do not duplicate the structured finding list there. Human constraints remain pinned
even when older CLI history is compressed. Age alone does not revoke a decision.
Questions do not overwrite the last substantive completed result in a new session's
context. Human answers retain their original wording; historical finding references
retain their order and identify the saved attempt even if the live ledger changes.
The presence of a session ID alone is not proof that its message history survived.
After process exit, the daemon checkpoints the private history of that session.
A compact handoff requires it to match the completed attempt's checkpoint: even
a nonempty but truncated transcript or message database requires full input in a
new session. Unknown history formats or missing proof also fail closed.

All attempts and structured reports remain in saved history; the attempt panel shows
IDs, origins, closures, checks and acceptance slices. Less repeated message text
does not guarantee fewer input tokens: retained CLI history also occupies context.
Older runs without the policy keep their original report contract and input history.
Workers can read that history with `swarm_run_show`, specifying the run and group:
each attempt includes its canonical review, implementation and strategy data when
present, plus the full question behind an accepted answer. The latest log is not
a substitute for older reports; positional answers must be read with their original
question and finding order.

### Accepted single-unit assignment

An explicitly enabled single-unit run keeps its accepted `stepId`, `unitId`,
`planRevision`, `unitRevision` and `inputRev` independently of verification receipts.
To read it, call `swarm_run_show` with `{ "run": "<run-id>", "group": "<group-slug>" }`.
The authorized group response contains `singleUnit`, including its current owner
and `limitMs`, `spentMs`, `remainingMs`. It is available before the first check and
survives daemon restart. For example, an accepted `parser` unit of step `code`
with revisions `p7` / `u3` / `i9` and a 10000 ms limit still reports 2500 ms spent
and 7500 ms remaining after a duplicate observation or restart.

This projection contains no worker bearer token or private verification key and
does not extend the reader's existing repository/group access. Runs without the
explicit assignment omit `singleUnit`. The continuation cursor uses the same
saved assignment and remaining-budget projection; it does not infer a next unit,
a completed handoff, or passed verification from admission. Receipt `revision`
continues to mean the check catalogue revision, not the plan or unit revision.
The accounting fields do not themselves trigger timeout, retry or continuation.

Enable it only on a new authenticated IPC `run` request, alongside `repository`,
`pipeline` and `task`, with:

```json
{
  "singleUnit": {
    "v": 1,
    "stepId": "code",
    "unitId": "parser",
    "planRevision": "p7",
    "unitRevision": "u3",
    "inputRev": "i9",
    "budgetMs": 10000
  }
}
```

The selected step must be a non-skipped managed implementation step of the
effective pipeline. Invalid assignments are rejected before enqueueing or creating
run refs. Worker headers are compared exactly, without whitespace normalization.

A CLI exit or missing process group alone does not prove that escaped descendants
stopped writing. Without an external containment guarantee the daemon retains the
revoked admission barrier and holds the reported result: it does not commit or
start a replacement writer. The ordinary local runtime adapters currently provide
no such guarantee. Restart preserves this uncertainty; retry does not waive it.
An intent interrupted before its spawn claim is instead safely released. An
already-issued continuation manifest keeps its cursor snapshot even as live group
budget readings change.
CLI exit closes the last confirmed work interval: an unknown descendant tree keeps
the physical barrier, but idle time is not charged as confirmed consumption. A later
tree-exit proof releases that barrier without manufacturing an additional interval.
After that interval is saved successfully, unchanged usage ticks do not rewrite or
republish the run; a failed save remains retryable, and later tree-exit proof is
handled separately. Best-effort descendant cleanup requires current ancestry or
process-group evidence: rounded process age and a remembered PID alone cannot
authorize a signal after reparenting. Losing that evidence does not release the
writer barrier.

### Interrupted implementation controls

The authenticated IPC `run` request can explicitly add `implementationContinuation`
alongside a valid `singleUnit` assignment and the pipeline's version-1 continuation
envelope. The [policy fields and request example](../verification-receipts.md#interrupted-implementation-continuation)
describe this new-snapshot-only contract. This is independent of review recovery,
receipt catalogs and the existing default attempt timeout; it does not increase the
ordinary thirty-minute limit for runs without the policy.

| Control in an opted-in run | Session/input | Assignment and consumption |
| --- | --- | --- |
| Continue after an eligible interruption | Exact resume with delta only after compatible post-exit history is proved; otherwise new generation with full input | Same unit, `planRevision`, `unitRevision`, `inputRev` and cursor; previous consumption and continuation count remain |
| Retry failed/cancelled implementation | Fresh generation and full input after exit; never silently restores a revoked conversation | Same accepted assignment and recorded consumption; no new quota |
| Restart step / new session | Revoke the old attempt, wait for physical exit, then full input in a fresh generation | Does not invent a next unit or change accepted assignment revisions; no budget reset |
| Retry with refresh-config | Validate replacement specialist/chain definitions atomically; incompatible assignment requires full input | Pipeline policy, opt-in, verification catalog, assignment and prior consumption stay frozen; invalid refresh changes nothing and starts nothing |
| Daemon restart | Recover saved ownership and intent, not an unconditional new process | Unknown prior owner retains its barrier; replay never replenishes quota |

Every new attempt has a fresh token and exact admission header. Explicit pause,
stop and cancel never create automatic continuation intent. No second writer is
authorized during the physical-exit barrier, including by Continue. Minimum window,
unit and step limits apply to both automatic and explicit continuation; unknown
token usage is displayed as unknown, not treated as unused quota. Wall time includes
waiting after first admission, while confirmed agent time stops at CLI exit even
when descendants have not yet been proved gone.

The minimum useful window is checked against every effective timeout, including
the specialist's own timeout, before spawning. A continuation never recreates a
missing interrupted worktree or writes into a replacement worktree: loss of that
workspace stops preparation rather than treating private history as proof that
uncommitted work survived. Final runtime usage and physical tree exit are separate
facts; a replacement waits for both before deciding its remaining token budget.

The group's Continue action is bound to the interrupted attempt shown to the
user. A stale tab cannot continue a newer interruption: the command is refused
without a spawn or budget charge and the panel refreshes the current state.
The authenticated IPC `retry` request expresses this action with
`{ runId, group, continueImplementation: true, attemptSeq }`, where `attemptSeq`
is the sequence in the displayed recovery projection. Missing or stale sequence
numbers are rejected; omitting `continueImplementation` retains ordinary Retry.
After the implementation hands off to the next step, its historical interruption
does not hide that step's ordinary Retry control. A budget stop before the first
implementation is still shown as a stop, not as a question that an answer can reset.
If the displayed attempt is still current but its wall budget expired while the
page was idle, Continue records the final budget stop; reloading cannot restore
the action. A definitive session-identity conflict is likewise shown as a stop
even while the old writer's exit remains unproved, without an Answer or Continue
shortcut. A refused automatic resume fallback does not turn an ordinary explicit
Retry into a hidden resume: Retry prepares fresh input after the exit barrier.

These rules apply only with the separate policy. Without it, existing Continue,
Retry, Restart and refresh commands retain their previous semantics. Neither a
refresh nor opening or reloading a run page opts a run in or requests continuation.

## Sequential handoff and authority

The daemon assigns each review its round and implementation attempt (the revision
being reviewed). This is an orchestrator identity, not a SHA supplied by the agent.
A managed attempt's first valid report is final: further reports from the same
attempt are rejected, even before process exit. An invalid first call can be corrected.
No next participant
starts until that process exits and the required result/commit is recorded
successfully. The accepted report is delivered as one list, not streamed findings.
Duplicate or late events cannot create another handoff.
Cancellation during asynchronous project or skills lookup also waits for that
preparation to settle: only then can the daemon prove the old attempt will never
spawn, release its barrier and schedule a replacement. No fictitious child process
needs to exit.

If outside-change protection stops an accepted handoff, its verdict stays pending
across daemon restarts. Answering the outside-change question applies that verdict
once; it does not waive review limits or replace a completed recovery strategy.

A rejection consumes that implementation revision. A subsequent approval requires
a fresh completed coder attempt with implementation evidence and passed required
checks after the final edit. Recovery strategy, a human answer or retrying the
reviewer alone cannot stand in for that implementation. The coder proposes repairs;
only the reviewer confirms closure in `resolved`, and may still find regressions.
Repeated broad investigation or a full gate needs a concrete reason, rather than
being an automatic cost of every round.

Every process attempt receives a new worker token and refreshed MCP configuration,
even when it resumes a conversation. Old tokens have no authority. The daemon
retains reachable private conversation state during the cycle and human waits, and
removes unreachable generations when replaced or the cycle finishes. This cleanup
does not remove the attempt history or touch the user's CLI home.
