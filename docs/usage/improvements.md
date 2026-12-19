# Review a proposed improvement

Use **Improvements** to investigate a recurring problem in a pipeline.
For example, several independent tasks might need repeated corrections
before review. The daemon can collect evidence, propose a configuration
change and compare it with the current setup. **You decide whether to publish.**

## Availability

This feature is experimental. Wait for active work to finish and start the
daemon with `EXPERIMENTAL_IMPROVEMENTS=1 aip daemon restart`. Keep the flag
in the launch environment for future starts. Then check
[global and project consent](../configuration/improvements.md).

| Symptom | Check |
| --- | --- |
| The menu is missing | Check the daemon flag and your access. |
| The list is empty | Verify the selected project, filters and readable source runs. |
| A proposal is waiting | Open the card and check the reason, budget and next eligible time. |
| You want to compare variants directly | Use [manual contrast probes](probes.md). They work without this experiment. |

Remove the flag and restart to disable access. The daemon retains policy,
history and reservations.

## Recurring problems

1. **Choose the scope.** Enable analysis for a project. Use `automatic_probes`
   only if you also want generation and experiments. Review the
   [limits](../configuration/improvements.md#inheritance-and-limits) first.
2. **Check the sources.** At least two independent tasks must show the
   problem within the history window. Ten retries of one task count once.
3. **Read the hypothesis.** Follow the evidence links. Check whether the
   proposed change addresses the source tasks and stays within scope.
4. **Inspect paired results.** Compare baseline and candidate on identical
   inputs. The comparison requires safety checks and statistical evidence.
   Six decisive wins can qualify. Five wins and one unknown cannot.
5. **Review the exact diff.** An agent can propose a change. Publication
   requires a separate human decision.

## Accept, reject and undo from the panel

Open **Improvements** from settings or the source task. Look at the
pipeline, revision and diff before selecting an operation.

| Operation | Result |
| --- | --- |
| Accept | Publish the selected configuration for future tasks. Active runs retain their snapshots. |
| Reject | Leave configuration unchanged and suppress the pattern and diff until a fresh independent sample or a reset. |
| Roll back | Undo the accepted version if no later edit conflicts. |
| Reset suppression | Allow a new evaluation. This grants neither acceptance nor a refund. |

**Confirm twice.** Choose **Confirm this operation** in the authenticated
panel, then check the native dialog on the daemon host. Match the project,
pipeline, operation, revision and preview digest. A missing desktop,
unsupported platform or timeout leaves the change unpublished.

For local confirmation, use the daemon-hosted panel from `aip web start`.
A standalone panel can request a decision but cannot confirm it. Reopen
the panel if its session expired. CLI, MCP and token headers cannot supply
the native confirmation.

**Check the receipt.** If the response is lost, use **Reload preview / receipts**.
Replay the original request to recover the saved result. A stale revision,
changed digest or revoked permission requires a new preview. Never reuse a
request ID for a different decision. **Decision history** records the actor,
time, evidence and actual diff.

## CLI

The current directory selects the project. Substitute your project path
and the IDs returned by list and show.

```sh
aip improvements settings get --global
aip improvements settings get --project /work/app --pipeline feature
aip improvements settings get --project /work/app
aip improvements settings set --project /work/app --expected-revision REVISION '{"mode":"off"}'
aip improvements list --project /work/app --pipeline feature --stage waiting --limit 20 --offset 0
aip improvements show IMPROVEMENT_ID --project /work/app
aip improvements preview PROPOSAL_ID --project /work/app
aip improvements history PROPOSAL_ID --project /work/app
```

Use `--global` alone for shared settings. For writes, get the revision
without `--pipeline`. A pipeline-filtered read describes a different scope.
On conflict, reread settings before editing.

<details>
<summary>Request a decision from the CLI</summary>

Use the revision and digest from the current preview. The commands below
illustrate alternative operations with sample revision 7.

```sh
aip improvements accept PROPOSAL_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id REQUEST_ID
aip improvements reject PROPOSAL_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id REQUEST_ID --reason "Not suitable for this project"
aip improvements rollback DECISION_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id ROLLBACK_REQUEST_ID
aip improvements reset DECISION_ID --project /work/app --expected-revision 7 --preview-digest DIGEST --request-id RESET_REQUEST_ID
```

</details>

## Reasons and resource measurements

- `insufficient_roots` means too few independent sources. Check `used` and
  `required`. Other selection reasons include `input_limit`, `cooldown`,
  `no_new_roots` and `rejected`.
- `reason` can include `code`, `scope`, `limit`, `used`, `requested` and
  `nextAt` in epoch milliseconds. Inspect the daemon's explanation before
  changing the policy.
- `resources.reservations` lists reserved cost and tokens by stage and
  attempt. `usage` separates analysis and generation. Missing measurements
  remain `null` and keep the full reservation. Restarting cannot refund it.
- `resources.probes` tracks paired runs. A pair can exceed a soft ceiling
  before its usage arrives. Unknown tokens block a new pair under a finite
  ceiling. Cancellation leaves existing measurements and reservations intact.

## IPC and panel HTTP

<details>
<summary>Settings, research and decision endpoints</summary>

Paths below are relative to `/api/improvements`.

| IPC method | Panel request | Scope |
| --- | --- | --- |
| `improvement_settings_get` | `GET /settings` | `global` or `project` with `repository` and optional `pipeline` |
| `improvement_settings_set` | `PUT /settings` | Scope, `patch` and `expectedRevision`. No pipeline filter. |
| `improvement_list` | `GET /research` | Repository and optional filters |
| `improvement_show` | `GET /research/detail` | `repository` and `id` |
| `improvement_pause` | `POST /research/pause` | `repository`, `id`, `expectedRevision` |
| `improvement_cancel` | `POST /research/cancel` | `repository`, `id` and optional `reason`, `expectedRevision` |

Settings reads include raw and effective values, origins, revision and reason.
Check `ok` on writes. An invalid patch returns field errors. A conflict
leaves configuration unchanged.

Filter research by `pipeline`, `stage`, `reason`, `sourceRunId`, `sourceTaskId`,
`updatedFrom` (inclusive) and `updatedTo` (exclusive). Bounds are UTC epoch
milliseconds. Filters combine with AND. Page with `limit` (1–100) and `offset`.
The summary counts readable chains before pagination. Detail includes the
ordered history and resource measurements.

Pause blocks new effects and survives restart. Work already started can
finish and count. Cancel is terminal for that improvement. Repeating it
returns the recorded outcome, including `stoppedRuns`.

Use `POST /decisions/preview`, `/decisions/history` or `/decisions/request`.
Check a request with `GET /decisions/pending?confirmationId=...`.
`POST /decisions/confirm` requires the authenticated same-origin panel and
native approval.

</details>

## Host MCP

The operator host exposes `swarm_improvement_settings_get`,
`swarm_improvement_settings_set`, `swarm_improvement_list`,
`swarm_improvement_show` and `swarm_improvement_decision_` tools ending in
`preview`, `history` or `request`. Pass IPC parameters inside `params`.
Workers and repair observers have no decision tools. Confirmation stays
with the operator.
