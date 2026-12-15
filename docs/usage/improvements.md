# Improvement policy and saved state

The daemon discovers recurring harness problems from completed ordinary tasks. It counts
independent source tasks, not messages, attempts or repeated reviews of one task. Discovery
does not generate a patch, schedule experiments, apply changes or accept a proposal.

## Availability

Improvements is an opt-in experiment. Wait for active work to finish, then run
`EXPERIMENTAL_IMPROVEMENTS=1 aip daemon restart` in the daemon's launch environment.
Keep that variable in your launcher for future daemon starts. This requirement also
applies to projects configured before upgrading. The flag does not replace the two
[policy consents](../configuration/improvements.md), access rights or resource limits.

Without the flag, all improvement clients refuse operations, including history and
settings reads. The panel hides its menu item, both settings groups and source-task
links. Saved list, card and settings bookmarks show an explanation and a way back
to the ordinary panel or settings without loading experimental data. While daemon
availability is loading, no improvement data is requested; a connection failure
offers retry rather than pretending the selection is empty.

With the flag enabled, an empty selection means no readable research matches the
selected project and filters, not that the feature is disabled. Choose an available
project from the selector; no filesystem path or proposal ID needs manual entry.
To disable the entire experiment, remove its launch variable and restart (or run
`EXPERIMENTAL_IMPROVEMENTS=0 aip daemon restart`). History, reservations and policy
remain stored but are unavailable until re-enabled. Ordinary tasks and manual
contrast probes do not need this flag.

## Recurring problems

### Walkthrough: from repeated tasks to a decision

1. In **Settings → AIP improvement**, enable the global allowance, then explicitly
   enable the selected project and pipeline. Start with `proposals` to pay only for
   analysis; use `automatic_probes` to permit generation and experiments as well.
   Review [policy inheritance and limits](../configuration/improvements.md) before
   enabling either mode. The effective policy, not an individual field, controls admission.
2. Complete ordinary tasks normally. At least two independent tasks must exhibit the
   same typed problem within the history window. Repeated attempts of one task cannot
   substitute for those sources. The selected bounded analyzer explains a hypothesis
   using evidence links; the bounded generator prepares an isolated configuration diff.
   Neither agent edits the active configuration or decides whether the experiment wins.
3. Follow **Improvements** from settings or the source task. Inspect the evidence,
   hypothesis, frozen baseline and candidate, paired results, stage-specific analysis
   and generation usage, probe spending and any waiting/stop reason. Harness², not an
   agent opinion, judges the same-input experiment. Six decisive wins with the required
   two-sided significance and safety checks can yield a recommendation; five wins and
   an `unknown` cannot. Unknown measurements are missing evidence, never zero cost or
   an assumed victory. Twelve reserved runs are a limit, not a promise of significance.
4. **Accept branch:** inspect the exact scoped diff and request acceptance. Confirm
   in the panel and the native host dialog. Only the saved receipt proves publication.
   The selected managed configuration changes; existing tasks keep their snapshots,
   and the next task receives the approved instructions. Use **Roll back** on the
   receipt to undo that version, with a new confirmation. Later edits cause a stale
   refusal instead of being overwritten.
5. **Reject branch:** decline the proposal, optionally with a reason, and confirm the
   operation. No configuration changes. The same pattern and diff stay suppressed
   across restarts until a full fresh independent sample or confirmed **Reset
   suppression** permits a new evaluation. Reset is not acceptance or a budget refund.

If you turn the YAML policy off while the daemon experiment remains enabled, history remains readable and already-started work still
counts, but no new research effect is admitted. Pausing one chain has that same admission
boundary; cancelling it also stops its active probes without stopping ordinary tasks.
Budgets for analysis, generation and probes are separate: exhausted or unknown remaining
resources explain a stop rather than silently falling back to unlimited work.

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
aip improvements preview PROPOSAL_ID --project /work/app
aip improvements history PROPOSAL_ID --project /work/app
aip improvements accept PROPOSAL_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id REQUEST_ID
aip improvements reject PROPOSAL_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id REQUEST_ID --reason "Not suitable for this project"
aip improvements rollback DECISION_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id ROLLBACK_REQUEST_ID
aip improvements reset DECISION_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id RESET_REQUEST_ID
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

Policy and saved-state methods are `improvement_settings_get`, `improvement_settings_set`,
`improvement_list`, `improvement_show`, `improvement_pause` and `improvement_cancel`. Decisions use separate,
narrow methods, never a universal state-transition command.
Parameters and results are validated. Unknown fields, mixed scopes, invalid counters and
unsupported changes are rejected rather than silently ignored.
Invalid patch errors identify the field path without echoing its submitted value.

- Get: `{scope:"global"}` or `{scope:"project", repository, pipeline?}`.
- Set: `{scope:"global", patch, expectedRevision}` or
  `{scope:"project", repository, patch, expectedRevision}`. A global scope forbids `repository`.
- List: `{repository, pipeline?, stage?, reason?, sourceRunId?, sourceTaskId?, updatedFrom?, updatedTo?, limit?, offset?}`.
  UTC epoch-millisecond bounds select the last update of a chain: `updatedFrom` is inclusive,
  `updatedTo` exclusive. An empty or reversed interval is invalid. Filters combine with AND.
  `sourceRunId` selects chains linked to that source; `sourceTaskId` resolves a queue task in
  the selected project to its started run. A waiting task without a source run has no research
  yet and returns an empty selection, not the entire project.
- Show: `{repository, id}`.
- Pause: `{repository, id, expectedRevision}`. Pauses exactly this active chain, persists across
  daemon restarts and refuses a stale revision. It prevents new effects; already-started work
  can finish and count. It does not switch the project policy off or resume itself.
- Cancel: `{repository, id, reason?, expectedRevision?}`. The cancel is journaled, terminal for that improvement
  only and idempotent across retries, including a lost response; it answers
  `{cancelled:true, stoppedRuns}` with the probe runs it asked to stop. History, measurements
  and accepted budget places stay; other improvements continue.

The panel exposes `GET /api/improvements/settings` with the get fields as query parameters,
and `PUT /api/improvements/settings` with the exact set object as JSON body.
Get returns `raw`, `global`, `project`, `effective`, `revision`, `origins` and `reason`.
Set returns `{ok:true,file,revision}`, `{ok:false,reason:"conflict",message}`, or
`{ok:false,reason:"invalid",errors}`. Clients must inspect `ok`, not treat a completed HTTP
request as a successful write.

Research reads use `GET /api/improvements/research` (list query fields) and
`GET /api/improvements/research/detail?repository=...&id=...`.
Commands use `POST /api/improvements/research/pause` and
`POST /api/improvements/research/cancel` with the exact IPC bodies above. There is no generic
status-setting route. Conflicts and access refusals remain errors; after a successful command
the panel rereads the detail before showing its resulting state.

The list's `summary` counts unique readable chains before pagination, after all list filters:
`problems`, `hypotheses`, `experiments`, `awaitingDecision`, `accepted`, `rejected`.
Repeated probe pairs never multiply the first three counts. Awaiting decisions counts only
currently open proposals. Unreadable or unavailable source runs exclude a chain and its counts.

Detail retains `state`, `history` (the revision-ordered timeline), and `resources`. Its
`research` projection adds readable source `evidence`, nullable scoped `diff`, baseline and
candidate `{id,digest}` identities, nullable `comparison`, and allowed `actions` with a reason.
The diff comes only from the authorized decision preview, never the candidate's private full
configuration diff. Until such a preview exists it is `null`, not an invented empty change.
Comparison contains owner-calculated wins/losses/ties/unknown, per-repetition outcomes and
readable run links, input comparability, p-value, minimum deciding pairs, significance threshold,
winner and explanatory reason. Missing comparison data is `null`. Clean checks describe only
the experiment's delivery check: they are not code quality, actual delivery or permission to apply.

In server mode, settings require `config.read`; writes require `config.write` on the project
or `config.global.write` globally. Pause and cancel require `improvement.cancel` on the project,
as well as readable linked sources.
Saved-state reads require `project.read` and `run.read`
on the linked source tasks, using their actual pipeline, author and tags rather than an
unscoped synthetic run. The server authenticates the caller; neither a body field
nor forwarding through a local socket grants operator rights.

## Accept, reject and undo from the panel

Open **Settings → AIP improvement** to choose global or project settings. Controls show raw,
inherited and effective values; saving changes only the selected source. Project consent is
explicit: a global automatic-probes setting does not silently opt a project in. Review the
limiting quota scope, remaining places, measured usage and waiting reason beside the policy.

Follow **Improvements** from settings, the main navigation or a source task. Choose a project,
pipeline, status and period; the funnel totals describe that entire readable selection, not
just the current page. Open a row to inspect its evidence links, timeline, scoped diff,
baseline/candidate hashes, paired outcomes and significance criterion. **Back to selection**
preserves filters and the page; direct card links also survive reloading the browser.
No proposal or project identifier needs to be copied into a form.

Use **Pause research** to prevent new work in that chain, or **Cancel research** for a terminal
stop. Started work and its accepted spending remain accounted for; neither action refunds
consumed places. After a command, the panel rereads the confirmed daemon state. An error or
revision conflict remains visible and does not announce success. Turning the YAML policy off
does not hide saved history. Unknown measurements are explicitly `unknown`; clean checks are
a limited experimental signal, not code quality or a claim of actual delivery.

The card embeds **Improvement decisions** when a proposal is available. Inspect the project,
pipeline, step, configuration source, exact diff, old/new values, comparison reference and
evidence before requesting a decision. Stale, unsafe or insufficient results explain why
acceptance is unavailable instead of offering an automatic application.
Acceptance uses a **managed project configuration source**, not a wholesale replacement of
`swarm.yaml`: unrelated YAML bytes and comments, the git index and HEAD remain unchanged.
Only future tasks in the displayed scope see the approved version. Already-running tasks
keep their saved configuration snapshot. No manual YAML transfer or git command is needed.

**Accept** or **Reject** first creates a confirmation request. Review the operation again and
press **Confirm this operation** in the authenticated browser session, then approve the separate
native confirmation dialog on the machine hosting the daemon. The dialog shows the operation,
project, pipeline, revision and exact preview digest; compare them with the panel before approving.
Rejection may include
an optional reason. The UI shows progress and records acceptance only after receiving the
daemon's saved receipt; a completed network request is not itself proof of application.

CLI and host MCP commands return `status: "confirmation_required"`, a `confirmationPath`
and an expiry time, not an approval token. Open that path on the panel's origin and sign in.
Requests expire after five minutes and are bound to the action, subject (when initiated by a
signed-in user), project, proposal/decision, revision, digest and request ID. A personal token,
worker/repair credential, system auto-answer, asserted actor or `human: true` cannot confirm.
The non-authoritative pending binding survives daemon restarts until that expiry. After commit,
retrying the same panel confirmation returns its saved receipt before stale-preview or native
confirmation checks, including when the earlier HTTP response was lost. It neither reapplies the
change nor asks for presence again. Completed pending responses include a scoped `receipt` DTO;
current read, source-run and write permissions still apply.
Even a valid programmatically obtained login session, page cookie, Origin or browser-like headers
are **not human consent**. The private signing capability issues a short-lived, operation-bound
attestation only after independent native user presence. Authentication and current project,
configuration and source-run permissions are still checked separately.

Native user presence uses macOS `osascript` or Linux `zenity`, with Cancel as the default. Cancel,
timeout, a missing command or desktop, and unsupported platforms fail closed: the pending request
does not publish anything. In particular a headless server cannot auto-approve; use a supported
interactive desktop on the daemon host. CLI, MCP and scripted HTTP/IPC clients can request panel
confirmation but cannot supply an approval flag or substitute their session for the native dialog.
In local mode, opening the daemon's panel page establishes a separate, short-lived HttpOnly
browser session. Its same-origin confirmation additionally requires the native dialog before it
is signed by a private daemon–panel capability;
the local socket, shared panel token and token headers are not substitutes for that session.
Reopen the panel page after restarting the panel or if its browser session expires.
Local confirmation is served by the **daemon-hosted panel**, which receives the private
signing capability in process. A standalone `aip web` instance on a separate port may preview
and request decisions but explicitly refuses to confirm them; open the daemon panel using
`aip web start` and reopen the returned confirmation path there. No signing key is distributed
through IPC, command output or the standalone panel's bearer token.

The **Decision history** section preserves the actor, time, reason, evidence and actual diff.
Use **Reload preview / receipts** after a lost response; the same request returns the existing
receipt without reapplying the change. A double click does not optimistically mark a proposal
accepted. **Roll back** is a separate confirmed operation on an acceptance receipt. Drift in
the base configuration or a newer managed version causes a stale conflict, preserving your
later edits; it does not force an inverse patch over them.
If no verified publication projection is available, the card explains that it is
rejection-only: **Accept** is disabled, but **Reject** remains available without applying the
configuration. A previously displayed durable preview can still be used to decline a stale
proposal; acceptance always rebuilds and checks its publication projection.
A pending confirmation always displays its original preview, never silently replaces it with a
new revision, and reports an explicit stale reason if it can no longer be verified. Stale acceptance
is blocked. Preview, pending and history responses expose scoped diffs and version hashes, not
the private full configuration/publication trees or snapshots of unrelated pipelines.

Reject suppresses the same pattern and operation in the same project/pipeline across restarts,
even if the text or candidate ID changes. Previously seen or duplicate roots do not count as
new evidence. A full threshold of new independent ordinary roots, or a confirmed **Reset
suppression** on that rejection receipt, permits a *new evaluation*, not acceptance of the old
proposal. The old refusal and reason remain in history. A new candidate must pass its own
experiment and obtain new human consent.

Decision IPC methods:

- `improvement_decision_preview` and `improvement_decision_history`: `{repository, proposalId}`.
- `improvement_decision_request`: `{action, repository, proposalId, expectedRevision,
  previewDigest, requestId, reason?}` for accept/reject; `reason` is allowed only for reject.
  Rollback/reset use `decisionId` instead of `proposalId` and the original receipt's binding.
  An exact repeat after commit or daemon restart returns the durable receipt before terminal-state
  preview checks. Current read/write permissions are required, but no second native confirmation
  or publication occurs. Changed binding fields under the same request ID conflict.
- `improvement_decision_pending`: `{confirmationId}`; evidence is still access-controlled.
- `improvement_decision_confirm`: reserved for the protected panel adapter. Generic
  `/api/ipc`, CLI and MCP cannot supply browser approval.

Panel HTTP uses `POST /api/improvements/decisions/{preview,history,request}`,
`GET /api/improvements/decisions/pending?confirmationId=...`, and a dedicated same-origin,
cookie-authenticated `POST /api/improvements/decisions/confirm`. Rights and live session are
rechecked after preview, including on receipt replay. Expired/foreign confirmations, stale
revision/digest, invalid configuration (with field path), unsafe/incomplete comparison and
revoked rights fail without a partial change or false acceptance. Refresh the preview rather
than copying YAML or retrying against a different digest under the same request ID.

## Host MCP

Only the operator host registers `swarm_improvement_settings_get`,
`swarm_improvement_settings_set`, `swarm_improvement_list` and `swarm_improvement_show`.
Each accepts `{params: ...}` containing the corresponding IPC parameters above and prints the
daemon result as JSON. Errors remain errors, not successful-looking text. Workers and repair
observers receive no new tools.

The host also registers `swarm_improvement_decision_preview`,
`swarm_improvement_decision_history` and `swarm_improvement_decision_request`, each with
`{params: ...}` matching IPC. There is deliberately **no confirmation tool**. The requesting
agent can show the independent panel confirmation path but cannot answer it for the person.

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

Settings additionally returns `quotas`; detail includes the same owner projection in
`resources.quotas`. Entries contain `stage` (analysis/generation/probes), `scope` (global/project),
`unit` (cost/tokens/slots/runs), `window` (24h/active), `limit`, `reserved`, `measured`, `remaining`,
nullable `nextAt`, and nullable `reason`. They include all relevant admissions, including manual
probes, without disclosing other projects' individual records. A free project quota does not
override an exhausted global quota. Remaining money and tokens use the owner's conservative
charge, not a subtraction of this card's spend from a global limit. Nullable totals never become
zero and monetary estimates are never inferred from token counts. A reservation is not measured
spend; cancelling does not refund an admitted window charge. Active slot release has no invented
future timestamp. The invalidation-only `improvements` stream event asks clients to reread these
authorized projections; reconnect and polling also refresh missed changes.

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
