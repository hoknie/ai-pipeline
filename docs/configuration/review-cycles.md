# Review and QA

Choose how the pipeline should handle a rejection.

| If you want… | Configure… |
| --- | --- |
| One review, one repair, then QA | [Single repair](#single-repair) |
| A reviewer to verify each revision | [Repeat reviews](#repeat-reviews) |
| Feedback on a plan before coding | `protocol: plan` on a separate planning cycle |
| Supervised checks for each unit | [Managed implementation](managed-implementation.md) |

## Single repair

Use this pipeline when QA can verify the repair independently.
Create [specialists](specialists.md) named `planner`, `coder`, `reviewer`
and `qa`. Save the steps in your pipeline file.

```yaml
steps:
  - { id: plan, specialist: planner }
  - { id: code, specialist: coder }
  - id: review
    specialist: reviewer
    on_reject:
      goto: code
      max_rounds: 1
      review:
        protocol: cases
        stagnant_rounds: 1
        recovery_step: plan
        advance_after_fix: true
  - { id: qa, specialist: qa }
```

The reviewer first defines the cases to check. After implementation, the
reviewer either approves or sends all blocking findings back together.
A valid repair proceeds directly to QA. If QA rejects, this pipeline waits
for a person.

Keep the reviewer immediately after the implementation step. Leave human
approval off the reviewer and omit `on_reject` on QA. Each managed cycle
needs its own steps, including the optional recovery step. Keep those steps
together when defining variants and skips.

## Before QA

When a code review leads directly to an enabled `qa` step, the daemon checks
types before spending tokens on the review. It checks again before QA so
repairs after review are covered. Plan reviews and case design skip the
early check. Both checks use the `qa` specialist's command permissions.
Authorize the first applicable command under its `allow_commands`.

| Project | Command |
| --- | --- |
| `package.json` defines `typecheck` | `npm run typecheck` |
| Otherwise, a root `tsconfig.json` exists | `node_modules/.bin/tsc --noEmit` |
| Neither | Skip this check |

A failed check, denied command or five-minute timeout stops the attempt
before the model starts. Inspect `typecheck.log` in the attempt directory.
Delivery checks still apply.

For standalone browser acceptance, authorize `npm run qa:browser` in a
project that provides it. In this repository the script builds the daemon
and panel, uses temporary state and fake agents, and launches an installed
Chromium. Look in `node_modules/.cache/p10-acceptance/` for screenshots and
`evidence.json`. Playwright test discovery cannot run this standalone script.

## Repeat reviews

Use this example if the reviewer should check the repaired code again.
Define `coder-strong` as a separate specialist or omit `escalation_specialist`.
Replace `npm run check` with your project's required command.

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
        protocol: cases
        stagnant_rounds: 2
        recovery_step: plan
        escalation_specialist: coder-strong
        required_checks: [npm run check]
```

The first rejection sets a baseline. Here, two revisions without closing a
blocking ID trigger one revised strategy. A second stagnant streak requires
a person. The five-return limit applies across the entire cycle.

A recurring cause can trigger recovery sooner, even if unrelated findings
closed. The daemon counts a cause once per blocking review. A second
occurrence requires a new approach. If recovery is unavailable or spent,
a person decides how to proceed.

A `review_cycle` stop is protected. Automatic answers and observers cannot
extend its budget. Answering the question preserves the counters.

## Scenario evidence and repeat reviews

The `cases` protocol adds a read-only design pass before the first
implementation. This costs one attempt per group and cycle. It uses no
rejection allowance. The reviewer defines 1–8 invariants with normal,
negative, transition and recovery examples.

For example, a cancelled job must never publish its result. Check a normal
completion, cancellation before publication, a late completion after
cancellation and a restart with that cancellation saved. Keep the cases
fixed so a later repair cannot silently narrow the requirement.

### Reproducing a failure class

Group related findings by cause. Give each addressed ID a proof and attach
one `proof.matrix` per family to a resolution. Use distinct named tests.

| Key | What to demonstrate |
| --- | --- |
| `original` | The reported failure changes after the fix. |
| `control` | A valid neighboring input still works. |
| `variant` | Other affected entry points handle the case. |
| `transition` | A state change preserves the rule. |
| `recovery` | Retry or restart preserves it too. |

Record `test`, `before` and `after` for every row. Rows inherit `proof.check`
or specify their own. If execution is unavailable, give a `staticReason`
and trace the path. This still requires a matrix and leaves mandatory checks
in force. For plan reviews, use decision examples from the plan.

## Structured reports

Use one role per report. Lists allow up to 50 items, IDs up to 80 characters
and text fields up to 2,000. Keep IDs unique within each list. Use
`needs_human` for an external blocker.

<details>
<summary>What each specialist must return</summary>

**Design reviewer.** Return `done`, empty `findings` and `resolved`, and
`review.matrix` rows with `id`, `invariant`, `normal`, `negative`,
`transition` and `recovery`.

**Coder.** Include `implementation.files`, `resolutions`, `checks` and a risk
list. A new risk needs `{id, scenario, expected, evidence}`. For each prior
risk, send `{id, evidence}` with fresh evidence. The daemon restores its
original scenario and expected result. Conflicting edits fail validation.

For every blocking ID, report `{id, change, tests}` and a proof with
`before`, `neighbor` and `check` or `staticReason`. Refer to a passed command
or a receipt in this report. Include the family matrix for addressed minor
issues too. Verify after the final edit.

**Reviewer.** Return `review.findings` and `resolved`. A finding needs
`id`, `severity`, `file`, `scenario`, `expected`, `evidence`, `origin` and
`reason`. Only `blocker` and `major` reject work. They need a stable `cause`
and `justification` with `requirement`, `impact`, `baseline` and `control`.

Keep open IDs and their scenarios stable. Close each with `{id,evidence}`.
Use `initial`, `missed` or `regression` for origin. A reopened case is a
regression. Give a different counterexample a new ID linked by `relatedTo`.

Verify every risk in `coverage`, each invariant in `boundaries` and every
matrix owner in `familyChecks` with `{id,evidence}`. For approval supply
`finalCheck.evidence` covering the task and adjacent critical paths.
On repeat reviews inspect the supplied Git range and affected dependencies.
Use the full scope if the range is unavailable.

**Recovery planner.** Return `strategy.summary` and ordered `slices` with
`title` and `acceptance`. For each repeated cause include a `changes` entry
with `cause`, `failed`, `replacement` and `test`. Preserve all requirements.

</details>

### Opt-in verification receipts

By default `required_checks` takes command names and the coder reports
`{command, result, evidence}`. Reviewers must assess those claims.

For daemon verification, set `on_reject.review.verification` to a v1
catalog with `revision` and `checks`. Each required command must match one
final entry. Define `id`, `command`, `scope`, `source`, `revision`, exact
`argv` and canonical `cwd`. Workers return `{receiptId}` for each check.

The daemon verifies scope, freshness and log integrity at acceptance.
A previous pass can become stale. Missing evidence blocks acceptance.
Refresh and variant changes cannot replace a frozen catalog.
See [verification receipts](../verification-receipts.md).

## Context and history

Automatic managed repairs with findings start fresh on Pi and in the
`cases` and `plan` protocols. The coder keeps the worktree, current findings,
human decisions and recent summaries. The full record remains available
through `swarm_run_show` with run and group. Other legacy runtimes retain
their session policy.

A valid report is final for its attempt. The daemon waits for process exit
and a successful handoff before starting the next participant. If outside
changes interrupt a handoff, the pending verdict survives a restart.
An answer applies it once. An invalid report can be corrected before exit.

Pi usage includes input, cache writes and output from completed context
compactions. Cache reads are excluded. One compaction can combine calls.

### Interrupted implementation controls

Use [Continue, Retry or Restart step](managed-implementation.md#interrupted-implementation-controls)
according to what stopped. If only the final gate failed, retry that gate.
Accepted units stay complete.
