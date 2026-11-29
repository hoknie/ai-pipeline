# Improvement policy

The `improvements` section of `settings.yaml` controls permission and resource ceilings
for improvement analysis and contrast probes. It is **off by default**, including for
existing projects after an upgrade. Saving this policy does not start an agent or apply
a change. Manual contrast probes do not require automatic improvements to be enabled.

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
- `changes` is also an intersection. Only `additional_prompt` of an existing step is
  supported. An empty list prevents generation.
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

## Panel

Open **Settings → AIP improvement** on either the Global or Project tab. The consent
checkbox is explicit for the selected level; inherited settings never tick it for a
project. Select the mode and edit the remaining policy fields in the JSON patch editor.
Existing fields omitted from a patch are preserved, including nested budget fields.
The page shows both source levels, the daemon's effective policy, value origins,
policy revision and blocking reason. A failed or conflicting save keeps the draft and
does not show success. This settings page does not execute an improvement or accept a
proposal.
Switching level or project while a save is pending does not apply the old response to
the new draft or mark that draft as saved.
