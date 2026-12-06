# Improvement policy and saved state

The daemon discovers recurring harness problems from completed ordinary tasks. It counts
independent source tasks, not messages, attempts or repeated reviews of one task. Discovery
does not generate a patch, schedule experiments, apply changes or accept a proposal.

## Recurring problems

The effective `analysis_period`, `history_window` and `min_roots` settings control discovery.
Evidence is scoped to a project, pipeline, step and a versioned, typed reason. Review returns,
recognizable execution failures and confirmed delivery conflicts can supply evidence; free
text and network, provider or model failures cannot. Probes, research tasks, service repairs,
experiment descendants and old tasks with unknown provenance do not supply independent votes.

The journal deduplicates event ids and persists source links, history watermarks, snapshots
and cooldowns. A replay or daemon restart does not create another independent task or repeat
an uncertain external call. Late delivery results are reconciled by rescanning history.
After a rejected hypothesis the same pattern needs a full new sample of previously unused
roots; resetting rejection does not bypass cooldown. Without fresh evidence, expiration of
cooldown alone does not rerun the previous sample.

Only a qualifying sample can request analysis. The analyzer must guarantee separate cost and
token ceilings and a finite timeout before admission. A runtime without those capabilities
is refused rather than claiming that a prompt instruction enforces a budget. The default
assembly supports native Claude Code 2.1.285 or later within the 2.1 release series, with
`sonnet` pinned to `claude-sonnet-5-5` for this bounded analysis only (the full native id
is also accepted). It uses an isolated
working directory, no tools, hooks, MCP, session persistence or compaction, one turn, 4,096
maximum output tokens, including thinking, and no request retries. Admission conservatively reserves 1,004,096
tokens (the pinned model's full 1,000,000-token context plus output) and USD 11.045056, charging
all tokens at the higher USD 10/M output price plus the 1.1× US inference premium.
Sonnet 5.5 always thinks; `MAX_THINKING_TOKENS=0` does not disable it.
The model, context and minimum supported version were checked against the
[Claude Code model documentation](https://code.claude.com/docs/en/model-config), and rates against
[official pricing](https://claude.com/pricing), on 2026-11-29.
The CLI's soft `--max-budget-usd` threshold is only
an additional guard, not the source of this guarantee. Configure both global and project
per-attempt and daily ceilings to cover these reservations. Custom providers or headers, runtime arguments,
other models/runtimes and unsupported CLI versions fail closed with `budget_unbounded`.
An unavailable pin or output whose `modelUsage` does not identify exactly that pin is not
accepted as a hypothesis; unknown usage retains the reservation and is not automatically retried.
Structured analysis supports at most 100 independent roots; a larger `min_roots` displays
`input_limit` and does not spend the analysis budget. Missing models, insufficient
budget, invalid structured output and uncertain completion are saved as reasons, not retried
on every timer tick. A refused admission is reconsidered when the effective policy or budget
conditions change, such as a released concurrency slot or expiration of a spending window,
without requiring another source task. Unknown usage retains the full reservation; recovery
holds its concurrency slot until stopping is confirmed or the guaranteed deadline expires.

The bounded prompt supplies a separate catalog of actual editable pipeline targets (at most
32 steps and 8 KiB, identifiers only). Evidence keeps its observed step: a delivery conflict
remains `delivery`, but that is not an editable target unless an actual pipeline step has
that id. The complete serialized prompt is limited to 64 KiB. Targets are revalidated
against current configuration when the response returns.

An accepted response names concrete instruction changes, an existing pipeline step, an
observable predicted signal and links to enough independent supplied sources. In `proposals`
the process stops at the saved hypothesis. In `automatic_probes` it delivers a durable,
hypothesis-keyed intention to candidate preparation without a human approval, and the
published candidate is checked by one automatic probe experiment: the source task of the
candidate's own evidence, two variants (the verified baseline snapshot and the candidate
snapshot) with six repetitions each, all twelve places reserved in the shared probe budget
before any run starts. The probes repeat one pinned input from the first pair: editing
`swarm.yaml` or moving attachments between repetitions does not change a running experiment,
and a lost or tampered snapshot blocks the plan with a reason instead of substituting input.

Automatic probes yield to ordinary work: they are created behind queued tasks, never start a
stopped queue and never bypass a disabled project or provider. Every new spend — analysis,
generation, the reservation and each next round — rechecks the effective policy, the model
availability and the consent; a lost consent holds the plan with a visible reason. Pause or
`off` forbids new effects while started work finishes and counts. A cancel is terminal for
that improvement only: it withdraws the pending plan, asks the active probe runs to stop,
and keeps the history, the measurements and the accepted budget places. The comparison of a
finished experiment is the only judge: only its safe recommendation (six pair wins the
harness comparison itself calls safe) may propose to a person; insufficient and unsafe
outcomes conclude without a proposal. Automatic probes never deliver: `autoDeliver` stays
off, the user's worktree is untouched, and probe runs are excluded from ordinary aggregates,
improvement sources and lessons. Terminal probe events do not start the next analysis.
Delivery rechecks the current mode; lowering the mode before handoff prevents it. `off` never invokes
an analyzer. Reading state is not an execution operation.

## CLI

All commands print JSON. They use the same daemon methods and access rules as the panel and host MCP.

```sh
aip improvements settings get --global
aip improvements settings get --project /work/app --pipeline feature
aip improvements settings get --project /work/app
aip improvements settings set --project /work/app --expected-revision REVISION '{"mode":"off"}'
aip improvements list --project /work/app --pipeline feature --stage waiting --limit 20 --offset 0
aip improvements show IMPROVEMENT_ID --project /work/app
```

Omitting `--project` selects the current directory. Use `--global` explicitly for the shared
source; it cannot be combined with `--project`. Get settings first and pass its `revision` as
`--expected-revision`. A conflict writes nothing. A successful write returns the new policy
revision for that same scope; reading settings again is recommended to refresh the effective
values and reasons. For a write, get settings **without** `--pipeline`: a pipeline-specific
project read has a scoped policy revision, while set updates only the global or project
source and does not accept a pipeline. Global reads also reject `--pipeline`.

List requires a project and accepts optional `pipeline`, `stage`, `reason`, `limit` (1–100)
and `offset` (nonnegative integer). Show requires the same project and an improvement id.
An id in another project is not found. A list contains only readable improvements, including
its total count; unreadable source tasks or pipelines are not exposed through a detail.

List also returns a `detection` array, independently of the saved improvement page. Each item
includes `used` independent roots, `required` threshold, `sourceRootIds`, `evidenceRefs`, the
typed `reason`, selection `status`, and `cooldownUntil` (epoch milliseconds). For example,
`used: 1, required: 2, status: "insufficient_roots"` explains why no problem was created.
`analysisReason` records the latest generation's admission or analysis refusal, and is omitted
unless every source in that analysis snapshot is readable, including sources outside the current
window. Selection statuses also distinguish `input_limit`, `cooldown`, `no_new_roots` and `rejected`.
All linked source tasks must be readable before the detector item or its evidence links are returned.

## IPC and panel HTTP

The five methods are `improvement_settings_get`, `improvement_settings_set`,
`improvement_list`, `improvement_show` and `improvement_cancel`. State is changed only by
the saved events of the process itself and by the narrow cancel method.
Parameters and results are validated. Unknown fields, mixed scopes, invalid counters and
unsupported changes are rejected rather than silently ignored.
Invalid patch errors identify the field path without echoing its submitted value.

- Get: `{scope:"global"}` or `{scope:"project", repository, pipeline?}`.
- Set: `{scope:"global", patch, expectedRevision}` or
  `{scope:"project", repository, patch, expectedRevision}`. A global scope forbids `repository`.
- List: `{repository, pipeline?, stage?, reason?, limit?, offset?}`.
- Show: `{repository, id}`.
- Cancel: `{repository, id, reason?}`. The cancel is journaled, terminal for that improvement
  only and idempotent across retries, including a lost response; it answers
  `{cancelled:true, stoppedRuns}` with the probe runs it asked to stop. History, measurements
  and accepted budget places stay; other improvements continue.

The panel exposes `GET /api/improvements/settings` with the get fields as query parameters,
and `PUT /api/improvements/settings` with the exact set object as JSON body.
Get returns `raw`, `global`, `project`, `effective`, `revision`, `origins` and `reason`.
Set returns `{ok:true,file,revision}`, `{ok:false,reason:"conflict",message}`, or
`{ok:false,reason:"invalid",errors}`. Clients must inspect `ok`, not treat a completed HTTP
request as a successful write.

In server mode, settings require `config.read`; writes require `config.write` on the project
or `config.global.write` globally. Cancel requires `improvement.cancel` on the project.
Saved-state reads require `project.read` and `run.read`
on the linked source tasks, using their actual pipeline, author and tags rather than an
unscoped synthetic run. The server authenticates the caller; neither a body field
nor forwarding through a local socket grants operator rights.

## Host MCP

Only the operator host registers `swarm_improvement_settings_get`,
`swarm_improvement_settings_set`, `swarm_improvement_list` and `swarm_improvement_show`.
Each accepts `{params: ...}` containing the corresponding IPC parameters above and prints the
daemon result as JSON. Errors remain errors, not successful-looking text. Workers and repair
observers receive no new tools.

## Reasons and resource measurements

Saved-state reasons use `{code, limit?, used?, requested?, scope?, nextAt?}`. `code` is the
machine-readable discriminator; `scope` identifies the constrained resource and `nextAt`, when
present, is an epoch timestamp in milliseconds. Policy reasons additionally explain a field
or missing consent. Display the reason and origins returned by the daemon rather than
recomputing eligibility or quotas in a client.

Agent budget measurements distinguish measured zero from unknown (`null`). Unknown usage
keeps the full reservation; a restart does not refund places or infer a cheaper amount from
tokens. Analysis and generation have separate budgets. Probe admission is shared with manual
probes, whose availability does not depend on automatic improvement consent.

Each list item and the detail include `resources: {reservations, usage, probes}`. Reservations expose
the exact stage, attempt, reserved cost and tokens, completion time and nullable measurements.
Usage separates `analysis` and `generation`, with `reserved`, nullable `reservedTokens`, nullable
`measured` and `measuredTokens`, and counts `unknown` and `unknownTokens`. If any measurement
is missing, that stage's corresponding measured total is `null`, never a fabricated zero.
These are the improvement's own reservations, not another project's aggregate consumption.

`probes` lists durable automatic plans separately from the analysis/generation reservations.
It includes the experiment id, status and waiting reason, a structured `admissionReason`
(`code`, `scope`, `limit`, `used`, `requested`) when admission was refused, and the latest
observed `spent` run/token counters with `unknownTokens`. An unmeasured token amount is not
free work: with a finite token ceiling it prevents another pair. The ceiling is soft because
an already started pair may exceed it before measurement completes. Comparison references
remain available after completion or cancellation; executable configuration snapshots are
never returned by these reads.

On upgrade, previously published candidates without a probe intention are reconciled once.
Eligible candidates still require current consent, available models and validated immutable
inputs before any reservation or execution. Ineligible historical stages retain an explicit
`recovery_skipped` reason rather than being silently restarted.

See [policy inheritance and limits](../configuration/improvements.md) for configuration fields.
