# Attempt observations

Collection can be enabled **only for a new run**: include
`"progressObservations":{"v":1}` and a valid `singleUnit` assignment or `unitPlan`
in an authenticated IPC `run` request. The opt-in is preserved through the queue
and in the run snapshot. Runs without this field do not collect observations;
refresh-config does not enable collection. Reading observations does not change
installed settings or active processes.

### Selecting a progress policy

Observation collection alone does not enable progress decisions. For a trial,
add these fields to the creation request for a managed implementation run:

```json
{
  "progressObservations": { "v": 1 },
  "implementationProgress": { "v": 1, "mode": "observe" }
}
```

`observe` records recommendations without changing execution; `enforce` permits
the policy to act within the run's existing limits. Both require a valid
`singleUnit` or `unitPlan`, a version-1 continuation envelope, finite
`implementationContinuation` budgets and exactly one managed review cycle for
the assigned implementation step after applying the variant and skips. Invalid
requests are rejected before enqueue. Omit `implementationProgress` or choose
`off` to keep ordinary behavior. Retry, restart and refresh-config preserve the
original mode; to change it, choose a different mode for a new run.

For an existing run and group, use the CLI:

```sh
aip observations RUN --group GROUP --attempt 3 --json
```

The same response is available through IPC `run_observations` with
`{"runId":"RUN","group":"GROUP","attempt":3}`, or host MCP
`swarm_run_observations` with `{"run_id":"RUN","group":"GROUP","attempt":3}`.
Omitting the attempt number selects the latest attempt **in the selected group**;
the response includes its number. This is a `run.read` operation, without a
privileged worker method or check execution. A group or attempt outside the
selected scope is rejected. This method does not return logs or their contents;
the original log-read permissions apply separately.

Each entry in `references` distinguishes record availability from log availability.
Log metadata is checked through the original authorized service on every read.
A deleted, integrity-unavailable or access-denied log returns `log: unavailable`
without a log ID, path or error text. Reading does not restore the file or rerun
the command.

The v1 response distinguishes `off`, `empty` and `observed`. `observations` contains
bounded events, monotonic intervals grouped by daemon epoch, aggregates, watermark,
coverage, gaps, a dropped-detail count, capabilities, activity and references to
accepted evidence. Receiving data on stdout or stderr marks receipt time, even
before a complete JSONL line arrives; it does not date a model event or count
parsed lines. Preparation includes registry lookup and is separate from confirmed process spawn; stop is a request,
not an exit. Clocks are not stitched together across restarts. The open tail of
an interval is unknown; its stored duration is only the confirmed prefix. Queue
time is measured from the internal enqueue marker to the group's first preparation;
later waits without direct boundaries remain unknown.

`durations` contains only known measurements in milliseconds; an absent field
**does not mean zero**. Overlapping tool intervals are combined; `wait` counts only
explicitly confirmed waiting. A command/check interval does not prove that the
agent was blocked. Process lifetime, tools, checks and wait **must not be added
together**. Without a direct span, inference and network remain unknown: remaining
wall time is never called “model time”. Current CLIs do not provide reliable direct
inference/network telemetry. An executor can report a check's physical start through
an optional callback; without it, check time is unknown.

Activity (reads, writes, cumulative tokens, diff size when a source is available,
repeated checks and full/delta context) is **not a measure of quality, completeness
or progress**. Compaction is recorded only from an explicit structured event from
a supported CLI; indirect guesses remain advisory. Unknown error formats are not
compared by hashing all of stderr. The normalizer supports only a complete
structured `aip-check-v1` key (check/test/cause class/code); temporary paths and
timestamps are excluded from the digest. An unsupported parser yields unknown,
not “error fixed”.

Token counters are published only when directly confirmed. Empty usage and absent
input/output counters remain unknown rather than measured zero, independently of
legacy budget accounting. A later incomplete step invalidates only its missing
cumulative counter: input=2/output=3 followed by input=5 yields input=7 and unknown
output, not the old output=3. Explicit zero remains a measurement. A directly
confirmed final total can restore a counter; a later complete step cannot fill an
earlier missing contribution. Missing or invalid reception time does not discard
an ordinal-confirmed counter update, but time coverage remains partial: the
counter cannot supply a timestamp or duration. Losing adapter telemetry invalidates
both token totals until directly confirmed again, including an explicit final
total equal to the previous one; unrelated messages cannot restore old values.
A separate Claude assistant response with absent, null or invalid usage leaves its contribution unknown:
later usage for other message IDs cannot complete the sum. Usage arriving for that
same ID, or a direct final total, can restore it. Direct final totals are forwarded
even when unchanged, so they can restore proof lost in the daemon's bounded buffer;
this does not repair partial time coverage or change legacy budget accounting.
Losing telemetry invalidates open spans from that source:
a later check or daemon restart cannot extend a process past a possibly lost exit.

Evidence comes from already accepted receipts and handoffs, not worker self-reports.
Repeating the same receipt with the same inputs is activity; a changed result for
a specific failing check is not a judgment that quality improved. References are
internal indices of existing records, not copies of output. Reading this summary
does not restore an unavailable source log. The summary does not promise that the
original log is available.

Each attempt retains up to 128 short events, 128 combined intervals, 64 open spans
and 128 evidence references; loss of details makes coverage partial. Raw paths,
argv/env, tool output, secrets and runtime tool IDs are excluded from the summary.
Deleting a run deletes the summary along with its existing attempt record.
Observations do not stop the agent or change its model, budget, cursor or verdict.
There is no dedicated panel page for observations.
