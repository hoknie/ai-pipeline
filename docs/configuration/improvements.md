# Improvement policy

The `improvements` section of `settings.yaml` controls permission and resource ceilings
for improvement analysis and contrast probes. It is **off by default**, including for
existing projects after an upgrade. Saving this policy does not start an agent or apply
a change. Manual contrast probes do not require automatic improvements to be enabled.

## Daemon opt-in

Before opening the settings or using any improvement client, wait for active work
to finish and restart the daemon with:

```sh
EXPERIMENTAL_IMPROVEMENTS=1 aip daemon restart
```

Only `1` and `true` (case-insensitive, with surrounding whitespace ignored) enable
the experiment. This is a daemon startup snapshot, not a project setting or client
toggle. Both YAML consents below are still required for automatic work, alongside
permissions and budgets. A flag-enabled daemon with policy `off` still allows history
reads but performs no new automatic work.

Existing installations also need the flag after upgrading. Without it, settings,
history and commands are unavailable and automatic work does not start or resume;
saved policy, history and reservations are not deleted. To disable, remove the flag
from shell exports or service configuration and restart, or explicitly run:

```sh
EXPERIMENTAL_IMPROVEMENTS=0 aip daemon restart
```

Re-enabling uses the same saved state and normal recovery rules, not fresh budgets.
Changing only a connected client's environment has no effect. See
[daemon operation](../usage/daemon.md#experimental-feature-flags).

## Explicit consent at both levels

Set a non-`off` mode in both the shared settings and the project's `aip/` configuration
directory. A project which only specifies a model has **not** consented. There is no
separate `enabled` flag: an explicit `mode: proposals` or `mode: automatic_probes` is
the consent for that level. Set either level to `off` to stop new automatic work.
The shared and project sources must be distinct files: a repository rooted at the
configuration home cannot reuse the shared file as project consent or write it through
the project settings endpoint.

Modes, in increasing authority, are `off`, `proposals` (analysis and hypotheses only),
and `automatic_probes`. The effective mode is the less active of the two explicit modes.

For example, shared `aip/settings.yaml` under your configuration home:

```yaml
improvements:
  mode: proposals
  projects: [/work/example]
  pipelines: [implement]
  changes: [additional_prompt]
  history_window: 604800
  min_roots: 2
  analysis_period: 3600
  cooldown: 86400
  agent: claude
  model: sonnet
  analysis:
    cost: 10
    tokens: 100000
    per_attempt_cost: 1
    per_attempt_tokens: 10000
    attempts: 2
    timeout: 300
    concurrency: 1
```

And the project's `aip/settings.yaml`:

```yaml
improvements:
  mode: proposals
  analysis:
    cost: 3
```

The project consents explicitly but can spend at most 3 on analysis. The shared
permission still only permits hypotheses, not candidate generation or automatic probes.
The selected agent/provider/model must be available before any admission; a missing or
unverifiable model is a blocking reason, not permission to choose a fallback.

## Inheritance and limits

- `projects` contains canonical repository paths; `pipelines` contains pipeline ids.
  Project allowlists intersect shared allowlists. Empty shared lists allow nothing.
- `changes` is also an intersection. Supported kinds are `additional_prompt` (replace
  the extra instruction of one existing step) and `skill_reference` (add or replace
  one existing local skill reference for that step, without editing or installing
  skills). Existing `[additional_prompt]` settings do not enable skill changes;
  explicitly include `skill_reference` in the shared allowlist and any project
  allowlist. An empty list prevents generation.
- `history_window`, `analysis_period`, `cooldown`, and stage `timeout` use finite,
  positive seconds. The history window takes the smaller value; the root threshold,
  analysis period and cooldown take the larger value. `min_roots` is a safe integer ≥2.
- `analysis` and `generation` have separate budgets: `cost`, `tokens`,
  `per_attempt_cost`, `per_attempt_tokens`, `attempts`, `timeout`, `concurrency`.
  A project can only lower expenditure, attempt, timeout, or concurrency ceilings.
  Expenditure ceilings default to zero: zero blocks admission, never means unlimited.
  Money is not inferred from tokens, and unknown usage is not treated as zero.
- `probes` contains `per_root`, `per_experiment`, `per_window`, and `concurrency`.
  Project ceilings only narrow shared ceilings. The absolute common limits remain
  12 places over a root's lifetime and 24 places in a rolling 24-hour database window.
  Manual and automatic probes share those limits; cancellation does not refund places.
  A known completed probe releases its concurrency slot, not its window or lifetime
  expenditure. Restarting reconciles completed probes without refunding those places.
- All counters are nonnegative safe integers (`attempts` is positive); monetary
  amounts are finite nonnegative numbers. Unknown fields, modes, or change kinds are
  errors, as are fractional counters and infinite durations.
- Agent, provider, and model inherit as a compatible selection. Changing the agent
  does not silently reuse the old agent's provider/model; changing the provider does
  not silently reuse its predecessor's model. Specify the new selection explicitly.

The settings response includes both raw levels, effective values, field origins,
a policy revision and a structured unavailable reason. Writes patch exactly one
level and require the revision returned for that same scope. Supported writers take
exclusive locks over the target and revision sources; overlapping writes return a
conflict and must read again before retrying. Source changes detected by the revision
checks also cause a conflict without writing. External editors do not take these
locks: a change between the final revision check and atomic rename can still be
overwritten (a check-to-use race). Avoid external edits while saving through AIP.
If a writer crashes, an adjacent `.aip-edit.lock` file may remain; remove it only
after confirming no writer is active. Invalid saved settings block work rather
than falling back to permissive defaults. No policy edit changes neighbouring YAML
sections.

## Candidate response restrictions

Generation accepts exactly one versioned operation, never YAML, arbitrary file paths
or patches. The hypothesis owns the pipeline, step, evidence and expected signal;
the model cannot replace them. Unknown steps, disallowed change kinds, malformed JSON,
unsupported schema versions, extra fields, multiple operations and model or stage
changes are rejected with a reason. A missing skill, unavailable model, no-op, changed
base or any direct or indirect weakening of permissions, commands, network, safety,
review or human-only checks also prevents publication. Refusal never produces a
partially accepted candidate or starts a probe.
Prompt operations append to existing instructions rather than removing them. A skill
replacement must preserve the complete previous skill content as a prefix; otherwise
it is refused because preserving its safety and review obligations cannot be assured.

In `automatic_probes`, a confirmed hypothesis is consumed from its durable preparation
intent. Generation has its own global and project reservation, timeout and attempt
ceiling; the initial implementation makes at most one paid attempt per hypothesis.
Only a bounded, tool-free native Claude route is supported; unavailable or unverifiable
routes do not fall back. An interrupted paid attempt retains its unknown expenditure
and is not sent again after restart.
Custom runtime command wrappers cannot inherit the native bounded route's guarantee.
The executable is pinned from the daemon's trusted PATH; a project's PATH override
cannot redirect either its version check or paid invocation and is refused.
Both processes use only the daemon's trusted environment. Project runtime environment
settings are refused, except a PATH identical to the daemon's; loader variables,
interpreter options and project credentials cannot reach even the version check.
The model receives the target instructions and a runtime-scoped local skill-name
catalog, not the full configuration snapshot, runtime environment or MCP credentials.

The candidate retains immutable executable baseline/result snapshots, SHA-256 hashes,
an exact replayable data diff, the target, evidence, expected effect and generator
provenance. A skill edit selects an isolated specialist clone for just the target step.
Executable snapshots and raw configuration diffs remain in trusted storage; list/show
responses redact these fields and opaque history intent payloads, including for local
clients. Public metadata retains hashes, operations and evidence references.
Neither preparation nor refusal writes configuration, skills, worktree files, index
or HEAD, and preparation does not launch probes or delivery. Source or skill drift
marks the work stale rather than rebasing it. Repeated intents reuse their saved
outcome; identical diffs link their sources to a single candidate. A refusal suppresses
the same problem pattern or scoped operation until a full effective threshold of independent new roots
is available in the validated, cited evidence; uncited historical Problem roots do
not count. The source variant is also selected from those cited roots, while the
Problem's historical roots remain immutable. Rewording a hypothesis or changing
only the base hash is insufficient.
Failure to store historical refusal records leaves preparation retryable, without
rejecting the current operation; an already paid response is reused on recovery.

## Panel

Open **Settings → AIP improvement** on either the Global or Project tab. The consent
checkbox is explicit for the selected level; inherited settings never tick it for a
project. Choose **Hypotheses only** or **Automatic probes**, then use the named controls
for projects, pipelines, change kinds, history, independent-root threshold, analysis
period, cooldown and agent/provider/model. Lists use commas; durations use seconds.
Analysis and generation each have separate money/token window and per-attempt budgets,
attempt counts, timeout and concurrency. Probe controls set root, experiment, window
and concurrency ceilings. Zero is a blocking limit, not unlimited access.

For example, on the Global tab explicitly select **Hypotheses only**, set Analysis →
Money per window to `10`, then save. On the Project tab for your repository explicitly
select **Hypotheses only**, set the same control to `3`, then save. Only that selected
source is patched: the project's budget narrows the shared ceiling without enabling
automatic probes or applying changes. Unedited fields are not written.

Each control shows the confirmed raw value, daemon-effective constraint and origins.
**Return to inheritance** removes just that selected source's override on save; it
does not copy an effective value into the file. Removing a project's mode withdraws
its explicit consent even when the global mode allows automatic probes.
The daemon quota cards distinguish the limit, held reservation, measured usage and
available remainder, with global/project scope, window and units. An exhausted global
quota can block work even when the project still has places. An unknown measurement
is shown as unknown, not zero; money is never estimated from tokens. A known next
opportunity is shown with its time; an unknown time is not a promise of admission.

The page also shows the policy revision and daemon blocking reason. A failed or
conflicting save preserves the draft and field errors without success. Use **Reload
confirmed policy (discard draft)** to read the current revision before trying again;
there is no automatic retry or overwrite. Live refreshes preserve unsaved input.
This settings page does not execute an improvement or accept a proposal.
Switching level or project while a save is pending does not apply the old response to
the new draft or mark that draft as saved.
