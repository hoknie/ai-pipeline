# Improvement policy and saved state

The improvement foundation stores policy and history. It does **not** start an analyzer,
generate candidates, schedule experiments, apply a patch or accept a proposal. Reading state
and restarting the daemon do not reserve new resources or execute saved intentions.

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

## IPC and panel HTTP

The four methods are `improvement_settings_get`, `improvement_settings_set`,
`improvement_list` and `improvement_show`. There is no public state setter or execution method.
Parameters and results are validated. Unknown fields, mixed scopes, invalid counters and
unsupported changes are rejected rather than silently ignored.
Invalid patch errors identify the field path without echoing its submitted value.

- Get: `{scope:"global"}` or `{scope:"project", repository, pipeline?}`.
- Set: `{scope:"global", patch, expectedRevision}` or
  `{scope:"project", repository, patch, expectedRevision}`. A global scope forbids `repository`.
- List: `{repository, pipeline?, stage?, reason?, limit?, offset?}`.
- Show: `{repository, id}`.

The panel exposes `GET /api/improvements/settings` with the get fields as query parameters,
and `PUT /api/improvements/settings` with the exact set object as JSON body.
Get returns `raw`, `global`, `project`, `effective`, `revision`, `origins` and `reason`.
Set returns `{ok:true,file,revision}`, `{ok:false,reason:"conflict",message}`, or
`{ok:false,reason:"invalid",errors}`. Clients must inspect `ok`, not treat a completed HTTP
request as a successful write.

In server mode, settings require `config.read`; writes require `config.write` on the project
or `config.global.write` globally. Saved-state reads require `project.read` and `run.read`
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

Each list item and the detail include `resources: {reservations, usage}`. Reservations expose
the exact stage, attempt, reserved cost and tokens, completion time and nullable measurements.
Usage separates `analysis` and `generation`, with `reserved`, nullable `reservedTokens`, nullable
`measured` and `measuredTokens`, and counts `unknown` and `unknownTokens`. If any measurement
is missing, that stage's corresponding measured total is `null`, never a fabricated zero.
These are the improvement's own reservations, not another project's aggregate consumption.

See [policy inheritance and limits](../configuration/improvements.md) for configuration fields.
