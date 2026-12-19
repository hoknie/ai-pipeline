# Verification receipts and protected logs

A receipt records the result of one approved catalog check on captured inputs;
it does not judge code quality, coverage or task completeness. Arbitrary shell
commands are not intercepted. Freshness is conservative: if the daemon cannot
prove matching inputs, an earlier pass is not a current pass.

To investigate a failure without starting another check, read each saved stream
from offset `0`, following **that stream's** `nextOffset` until `eof`:

```sh
aip run check-output RUN RECEIPT --group GROUP --step STEP --attempt 3 --stream stdout --offset 0 --limit 4096 --json
aip run check-output RUN RECEIPT --group GROUP --step STEP --attempt 3 --stream stderr --offset 0 --limit 4096 --json
```

Concatenate the decoded bytes for each stream before decoding UTF-8 (a character
can straddle pages). An empty complete stream is not a missing or truncated log.
Reading both streams changes neither the receipt outcome nor the check budget.

Verification receipts distinguish what the daemon observed from whether that observation
still applies to the current inputs. The opt-in protocol includes a managed check request
path; it never turns text in an agent report into proof of success or intercepts arbitrary shell.
Existing runs without the policy retain their previous reporting behavior.

## Deterministic checks between steps

After a completed step in a work group the daemon checks the committed
revision before launching the next ordinary specialist or managed reviewer.
The first review compares with the run base. Later reviews use the previous
accepted implementation when available. Git supplies changed path counts,
test path hints and `diff --check` diagnostics. A missing comparison is
reported as unavailable. These checks do not run project scripts. They skip
the initial design pass and replay probes with frozen inputs.

### Pinned regression tests

Projects using affected Vitest checks can register paths in the root
`package.json`. The worker reads these rules from the run's base commit.
The configuration is shared across pipelines.

```json
{
  "aip": {
    "workerChecks": "affected",
    "regressionTests": [
      { "when": "src/orders/", "test": "test/orders.test.ts" },
      { "when": "src/limits.ts", "test": "test/limits.test.ts" }
    ]
  }
}
```

A trailing slash matches a directory, otherwise the path is exact. Up to
64 rules are supported. When a worker runs a targeted Vitest command without
a project or test-name filter, matching regression files are added before
caching and Vitest selection. The eight-file bound and `--changed` still
apply. Split an oversized selection. Filtered commands retain their exact
scope. No command is launched from a model report. A pipeline without a
worker test command gets no automatic Vitest result.

The worker collects per-test counts and up to twelve failing titles from a
temporary JSON report. The next specialist gets a bounded summary for matching
source snapshots, failures first. Older exits are marked historical. Results
are advisory, including skips, missing reports and targets that select no tests.
They cannot satisfy a required receipt or replace QA or the delivery gate.
Write test names that describe the invariant and never include secrets in names.
For a state transition, include the denied path, success and recovery. Test
the producer and consumer together wherever a mock could hide a dropped event.

## Targeted Vitest checks in worker shells

This repository enables `"aip": { "workerChecks": "affected" }` in its root
`package.json`. Other Vitest projects can enable this setting. This setting applies
to specialist launches in that worktree. It leaves developer shells, CI, pipeline
actions and the managed receipt protocol below unchanged.

After editing, use `npx vitest run test/path/example.test.ts` with one to eight exact
test paths relative to the worktree root. Optional `--project` and `-t` narrow the
selection. A Node preload in the worker environment blocks full npm checks, unfiltered
Vitest and project-wide type checks. It limits Vitest to one worker and intersects
the requested files with Vitest's `--changed` selection from the run base. A missing
match fails. Dynamic loading and browser routes may escape dependency analysis.
Record unverified scenarios explicitly. Never report a targeted result as a full pass.

The last fifth of an attempt, capped at four minutes, is reserved for handoff.
The prompt supplies both deadlines. Targeted Vitest stops at the earlier deadline.
Normal exits, including failures, are recorded atomically in the group's
`worker-checks` log directory before the specialist reports. Further requests for
the same selection and unchanged inputs reuse the exit code across attempts.
Task notes, checkpoints and local worker artifacts do not invalidate results.

Failed checks print a bounded summary of test names, assertions and source locations.
OpenCode v2 workers also receive recent failures with the target and exit code in
the Vitest tool result, even when a shell filter shortens the output. Successful
tool calls carry the remaining work and report time. Group independent reads in
one model turn. Do not poll the clock or repeat denied commands.

If more context is needed and the command is permitted, use
`npx vitest --aip-output=latest:0` in the worker shell. The preload reads
the latest failed targeted check in this group and exits before Vitest starts.
Check the target and original exit in the header. For another page, replace the
last argument with the value of `next`. The log retains the last 4 MiB of
stdout and stderr and marks truncated output. Reading a page does not verify
the current tree. Older records without captured output cannot be replayed.
Input changes during execution, interrupted checks and budget cutoffs cannot produce
a reusable success. The next specialist sees recent historical exits with its prompt.

For OpenCode v2 with a private conversation database, attempt usage includes
descendant messages and history compactions recorded after launch. A resume
excludes prior messages. Cache reads are excluded. The runtime reconciles the
ledger on completed steps and at exit. Without a private ledger the JSON stream
alone can undercount nested work.

These local records are advisory. They do not establish immutable inputs, cover
external services or replace authenticated verification receipts. Enforcement
depends on Node inheriting the worker environment. It is not a sandbox for arbitrary
scripts, custom test runners or programs that remove the preload.

## Explicit single-unit assignment

The authenticated IPC `run` request can separately opt in to one accepted implementation unit:

```json
{
  "id": 1,
  "method": "run",
  "params": {
    "repository": "/absolute/path/to/repository",
    "pipeline": "feature",
    "task": "Implement the parser",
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
}
```

The step must be a managed implementation step of the selected effective pipeline. Identity
strings are nonempty and at most 200 characters; the budget is a nonnegative safe integer in
milliseconds. Omitting this block preserves the previous worker protocol; enabling verification
or refreshing configuration does not opt an existing run in.

The daemon supplies the assigned worker with a non-secret `singleUnit` header containing the
accepted identities, run/group IDs, attempt sequence, nullable generation and admission ID.
Pass that exact header to mutating worker tools, including `swarm_report`, `swarm_artifact`,
`swarm_check_request` and worker queue mutations. The existing worker token remains required:
the header alone grants no authority. Missing or mismatched headers and expired tokens are
refused before mutation. Read-only calls do not require this header. Assignment and recorded
time do not imply that a unit is complete, a check passed, or a continuation should start.
Connection-backed remote MCP bridges carry the same header in their daemon IPC envelope,
without changing remote tool arguments or JSON-RPC messages. The daemon-generated bridge
command supplies it automatically. Repair observers remain service-group workers, not owners
of the implementation unit, and keep their separate repair authorization.

## Interrupted implementation continuation

Continuation is a separate **creation-only** opt-in on the authenticated IPC `run`
request. Add the following beside `singleUnit` in the example above, using a pipeline
with `continuation_envelope: { version: 1 }`:

```json
{
  "implementationContinuation": {
    "v": 1,
    "automatic": true,
    "attemptTimeoutMs": 2000,
    "maxContinuations": 1,
    "minAttemptMs": 1000,
    "unitWallMs": 20000,
    "unitTokens": 10000,
    "stepWallMs": 30000,
    "stepAgentMs": 8000,
    "stepTokens": 20000
  }
}
```

| Field | Meaning |
| --- | --- |
| `v` | Policy version; exactly `1` |
| `automatic` | Whether an eligible interrupted implementation may continue without a person issuing Continue |
| `attemptTimeoutMs` | Maximum reserved runtime window for one attempt, in milliseconds |
| `maxContinuations` | Maximum number of continuations after the initial attempt |
| `minAttemptMs` | Minimum useful attempt window; positive and no greater than `attemptTimeoutMs` |
| `unitWallMs` | Wall-time limit for the accepted unit, starting at first admission, including waits and pauses |
| `unitTokens` | Soft cumulative token limit for the unit; unknown usage is not zero |
| `stepWallMs` | Wall-time limit for the implementation step |
| `stepAgentMs` | Cumulative confirmed runtime limit for the step; unit runtime also remains bounded by `singleUnit.budgetMs` |
| `stepTokens` | Soft cumulative token limit for the step |

All numeric limits are finite nonnegative safe integers; zero prohibits the corresponding
action or consumption. The positive minimum window rules out a zero attempt timeout.
The version and boolean have their own exact types; unknown policy fields are refused.
Before enqueueing or creating run refs the daemon validates the entire policy, the
explicit `singleUnit` assignment, the effective non-skipped managed implementation
step, and the pipeline's version-1 continuation envelope. Errors include the field
path. `automatic: false` still opts into the bounded continuation contract; omitting
the whole policy does not.

The saved run policy is copied at creation and persisted separately from mutable
configuration. Existing snapshots with a missing or null policy stay off. A check
catalog, continuation envelope or single-unit assignment alone does not enable it;
configuration refresh and probes do not inherit or introduce it. There is no installed
YAML flag or global form for this policy.

Timeout revokes the old worker lease and token, not the accepted assignment. Another
writer must wait for proof that the complete previous process tree exited, or a
serialized proof that it cannot spawn. CLI exit alone is insufficient. Continuation
keeps tracked and untracked work in the same worktree without reset, commit or
delivery. Resume requires exact compatible post-exit history; otherwise full current
input is supplied in a new session. An exhausted budget or unknown required usage
does not authorize an automatic retry. See [continuation controls](configuration/review-cycles.md#interrupted-implementation-controls)
for the distinction between Continue, Retry and Restart.

## Managed worker checks

`swarm_check_request({checkId})` resolves an approved ID from the frozen pipeline catalog.
The daemon, not the worker, selects argv, cwd, environment and limits. Required checks use
`final` IDs; additional `target` IDs cannot replace final evidence or expand a specialist's
existing command permissions. Read-only reviewers do not acquire shell authority.

Concurrent requests for the same check and input fingerprint return one receipt. Both running
and terminal observations are reused without another process or budget charge. To diagnose a
flaky check or changed external inputs without a source change, supply
`rerun: {previousId, reason}` referring to the latest terminal receipt. This creates a separate
record; replaying that same request returns its successor rather than charging again. Admissions
are persisted before execution, capped at 50 per attempt (covering the maximum required
catalog), with a ten-minute deadline and an 8 MiB hard output limit. Storage quotas can
retain less, with explicit loss metadata.

Use `swarm_check_status({receiptId})` for the historical outcome, separately computed freshness,
exit facts, bounded sanitized diagnostic tails from both streams and output availability. Use
`swarm_check_read_output({receiptId, stream, offset, limit})` to read published bytes repeatedly
without execution. While output is unpublished, poll status instead of requesting a rerun.
After changing inputs, request the current check again; a previous passed receipt is not a
substitute for the complete fresh final set. An explicit rerun supersedes its earlier receipt
for the gate, even if the earlier result passed and the rerun failed; old logs remain readable.
Unaccounted external inputs remain unknown.

Execution requires a trusted supervisor with descendant containment and equivalent immutable
inputs or an enforced writer barrier. The default daemon supports a deliberately narrow check:
literal `aip-module-syntax --parse <tracked-file.mjs>` with catalog `cwd: .`, on supported Unix Node runtimes.
The tracked regular file must fit within 256 KiB. A fixed supervised Node parser constructs
`vm.SourceTextModule` from an immutable copy: it checks module syntax without linking imports,
evaluating user code, running repository hooks or accepting arbitrary executable arguments.
This is a daemon parser catalog operation, not a shell executable or Node CLI check. It never
fulfills a required `node --check` check: that command is rejected before admission rather than
receiving a parser receipt. Configure and approve the distinct parser operation explicitly.
Its sole parsing worker is a thread of the owned supervisor, with bounded resources and no
user-code subprocesses. The complete source snapshot is verified against the exact submitted
commit before handoff; a different file, path set or mode cannot reuse its final evidence.

Other commands (including npm scripts), unsupported paths and unsupported platforms report an
explicit **capability gap before admission**. Native CLI process groups alone are not containment.
An application may inject another supervised execution adapter; the test adapter is not an OS sandbox.
For legacy snapshots the previous shell/report path remains available without receipts. A
managed snapshot is never silently downgraded to that path. Cancellation and restart do not
restore old worker tokens, and recovery reconciles ownership without respawning a check.

## Historical outcome is not current evidence

A historical `passed` records a complete successful observation. Current applicability is
evaluated separately: `fresh`, `stale`, or `unknown`. A changed input makes earlier evidence
stale; missing isolation or unknown inputs prevent it from being accepted. Later loss of
log bytes does not rewrite history, but prevents that receipt from proving success now.

Sanitized examples for a human review:

| Receipt | Historical outcome | Current applicability | Log | Accept now? |
| --- | --- | --- | --- | --- |
| `example-A` | `passed` | `fresh` | complete stdout/stderr | Yes, if all other required checks match |
| `example-B` | `passed` | `stale`: lockfile changed | complete | No; the historical success remains visible |
| `example-C` | `unknown` | `unknown` | incomplete: `overflow` | No; retained output is only a prefix |

For example, a retained line saying “all tests passed” in `example-C` cannot supply missing
exit, input, or stream-completeness facts. Human evaluation should confirm that the three
cases are distinguishable without reading the command output.

## Reading a log in pages

The daemon log service reads by `(logRef, stream, offset, limit)`, not a filesystem path.
`stream` is `stdout` or `stderr`; offsets and limits count bytes, not characters. A page
contains base64-encoded bytes, `offset`, `nextOffset`, `eof`, `complete`, and `losses`.
Limits must be positive integers no greater than 65,536 bytes; offsets must be nonnegative
integers within the stored stream. An offset exactly at the end returns an empty EOF page.

For a 100,000-byte stderr stream, request offset `0`, limit `65536`, then request offset
equal to the returned `nextOffset`, again with limit `65536`. The second response has
`nextOffset: 100000` and `eof: true`. This reads the same stored observation without
restarting a command. Decode bytes incrementally: a UTF-8 character can cross a page boundary.
This describes the service contract, not an additional public CLI command.

The read-only IPC methods are `verification_log` (metadata) and `verification_log_page`
(bytes). Both take `logRef` and `scope`: `runId`, `groupId`, `stepId`, `unitId`,
`attemptSeq`, nullable `generation`, and `invocationId`. The page method additionally
takes `stream`, `offset`, and `limit`. The authenticated actor is supplied by the transport,
not a caller-selected subject. A worker may supply its report `token`; the daemon permits
only its currently running attempt, and rechecks that token on the next request. Neither
method can create, append to, or seal a protected log.
Historical resolved checks expose a structured `log` link containing `logRef` and the
complete `scope`; use that link directly for the first metadata or page request. No
producer-side invocation data or parsing of diagnostic text is needed.

Authorization is checked for every metadata request and every page, including the second
page. A reader needs current access to the run and the matching group/attempt scope;
revocation between requests stops continuation. Denial does not reveal whether the ID exists.
The writer and internal integrity lookup are daemon-only APIs. Worker publication, ordinary
artifact lists, and ordinary artifact content reads do not expose or replace protected logs.
An installation must wire its authorization policy; an unwired reader denies all requests.

## Completeness, integrity, and retention

An empty sealed stdout/stderr pair can be complete. In contrast, `overflow`, stream loss,
unsafe redaction, a missing object, or corrupt bytes must never count as complete evidence.
The storage retains a prefix up to its object/group quota and records received and stored
byte counts separately. `eof` only means the end of the **stored** bytes; inspect `complete`
and `losses` before treating it as the end of the actual observed output. Secrets are
redacted before persistence, including secrets split across producer chunks. An unresolved
secret prefix at a truncated stream's end is redacted rather than published literally.
The number of stored chunk objects is also bounded; many tiny appends can exhaust that
quota before the byte quota and likewise produce explicit `overflow`.

The daemon durably seals log bytes and their manifest before recording a terminal success.
A log alone never proves that a process exited successfully. Restart recovery can retain
sealed objects without inventing a terminal event. The coordinated sweep checks references
from all persisted receipts, including running intents: it removes unreachable sealed objects
and incomplete temporary objects, while preserving active streams.
Retrying an attempt or cleaning its worktree does not remove sealed logs. Their lifetime
is the run's lifetime: run deletion and the coordinated sweep remove their metadata and bytes.
Integrity is rechecked when evidence is consumed; a once-valid reference is not permanent
permission to accept missing or modified output.

If a crash seals a log but loses the terminal receipt transaction, a later completion
cannot reconstruct the original exit-time input snapshot by rereading the tree. It remains
`unknown`, even if someone restored the original source bytes before retrying the event.
An unavailable input barrier likewise means unknown evidence, not a dropped process-exit
event. Input collection streams file contents with bounded buffers and caps total bytes,
entries, and Git metadata; exceeding a cap is incomplete input evidence, never a cache hit.
