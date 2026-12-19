# Managed implementation

Use this reference when one implementation step needs a fixed budget,
verified handoffs or several sequential units. For a normal coding task,
start with [review and QA](review-cycles.md).

| Need | Creation setting |
| --- | --- |
| Track one accepted assignment | [`singleUnit`](#accepted-single-unit-assignment) |
| Run a series of units | [`unitPlan`](#sequential-implementation-units-explicit-opt-in) |
| Resume after interruption | [`implementationContinuation`](#interrupted-implementation-controls) |
| Authorize a limited repair | [`unitEscalation`](#alternate-specialist-for-one-implementation-unit) |

These settings apply to new runs. Check the snapshot before relying on them.

## Roll out on new runs

1. Use the authenticated creation request with `progressObservations: { v: 1 }`
   and `implementationProgress: { v: 1, mode: observe }` for a **new** managed
   run. Check that its snapshot has the intended continuation envelope,
   assignment, catalog and limits. The pipeline editor's **Managed implementation**
   setting controls the template for future runs (inherit, units or off), not
   `implementationProgress`. Progress policy alone grants neither continuation
   nor receipts. A run with only `required_checks` still uses the legacy report
   contract.
2. In the managed step, compare the proposed explanation and its references with
   the exact attempt and saved outputs. Check that quiet but productive work and
   long checks are not mistaken for stalls, unknown is not counted as zero, and a
   stopped writer cannot be replaced before physical exit. Check the pinned provider
   and allowed runtime/permissions before enabling a stronger route. An unavailable
   or unauthorized route cannot silently substitute a different provider.
3. Enable `enforce` only for subsequent snapshots after a person confirms the
   reasons are actionable, stops respect the accumulated unit/step budget, and
   read-only or protected states expose no shortcut. Roll back to `observe` (advice
   only) or `off` (no progress decisions) for future snapshots. Saving the editor
   or refreshing config does not flip the policy of an existing run or stop its
   processes. Verify rollback by comparing a new snapshot and a preexisting one.
   Let opted-in runs finish on a compatible daemon or stop them through normal
   controls; do not hand active managed state to an older unsupported daemon.

Use **Continue** for the exact eligible interrupted attempt, **Retry** for a failed
attempt, and **Restart step** for intentionally fresh session input. If all parts
were accepted and only the final catalog gate failed, Retry repeats that gate,
not accepted writers. Restarting the daemon reconciles saved ownership; it is not
permission to start a second writer. Refresh-config is not a budget reset.
An exhausted protected stop is not bypassed by an observer or auto-answer.
The token ceiling is soft: available usage is accounted for at observed boundaries,
not enforced token by token by the model provider.

For rollout evidence, record the build and snapshot, actual starts/accepted handoffs,
replayed parts, automatic continuations/escalations and UTF-8 bytes actually sent
for input (initial, compatible delta and full fallback separately). Counting fake
runtime effects verifies orchestration, not model throughput or quality. Wall-clock
savings have not yet been confirmed. Review the explanations and rollback manually
before rollout; passing a catalog gate does not replace review or QA.

## Verification catalog

Set `on_reject.review.verification` on the reviewer step to opt new runs into
managed receipts for that cycle. For example, inside `on_reject.review`:

```yaml
required_checks: [aip-module-syntax --parse src/parser.mjs]
verification:
  v: 1
  revision: parser-catalog-1
  checks:
    - id: parser-syntax
      command: aip-module-syntax --parse src/parser.mjs
      scope: final
      source: project
      revision: parser-check-1
      argv: [aip-module-syntax, --parse, src/parser.mjs]
      cwd: .
```

`revision` identifies the catalog; each check also has its own stable `id`,
`source` and `revision`. `argv` and `cwd` pin the invocation. Use `scope: target`
for unit checks; each `required_checks` command must map to exactly one `final`
ID. The catalog does not extend the assigned specialist's `allow_commands`.
See [supported execution adapters](../verification-receipts.md#managed-worker-checks)
before selecting a command.

Only catalog version `1` is accepted. New runs freeze the effective catalog and
its required checks; refresh-config does not add or replace them. Omitting
`verification` leaves the legacy `required_checks` reporting contract in place.
The catalog alone does not enable a unit assignment, continuation, observations,
progress decisions or escalation.

## Accepted single-unit assignment

An explicitly enabled single-unit run keeps its accepted `stepId`, `unitId`,
`planRevision`, `unitRevision` and `inputRev` independently of verification receipts.
To read it, call `swarm_run_show` with `{ "run": "<run-id>", "group": "<group-slug>" }`.
The authorized group response contains `singleUnit`, including its current owner
and `limitMs`, `spentMs`, `remainingMs`. It is available before the first check and
survives daemon restart. For example, an accepted `parser` unit of step `code`
with revisions `p7` / `u3` / `i9` and a 10000 ms limit still reports 2500 ms spent
and 7500 ms remaining after a duplicate observation or restart.

For request fields and a complete example, see
[single-unit assignments](../verification-receipts.md#explicit-single-unit-assignment).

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

## Interrupted implementation controls

[Configure the policy and budgets](../verification-receipts.md#interrupted-implementation-continuation)
when you create the run. The controls below apply only to opted-in runs.

| Control in an opted-in run | Session/input | Assignment and consumption |
| --- | --- | --- |
| Continue after an eligible interruption | Exact resume with delta only after compatible post-exit history is proved; otherwise new generation with full input | Same unit, `planRevision`, `unitRevision`, `inputRev` and cursor; previous consumption and continuation count remain |
| Retry failed/cancelled implementation | Fresh generation and full input after exit; never silently restores a revoked conversation | Same accepted assignment and recorded consumption; no new quota |
| Restart step / new session | Revoke the old attempt, wait for physical exit, then full input in a fresh generation | Does not invent a next unit or change accepted assignment revisions; no budget reset |
| Retry with refresh-config | Validate replacement specialist/chain definitions atomically; incompatible assignment requires full input | Pipeline policy, opt-in, verification catalog, assignment and prior consumption stay frozen; invalid refresh changes nothing and starts nothing |
| Daemon restart | Recover saved ownership and intent, not an unconditional new process | Unknown prior owner retains its barrier; replay never replenishes quota |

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
