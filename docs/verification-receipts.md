# Verification receipts and protected logs

Verification receipts distinguish what the daemon observed from whether that observation
still applies to the current inputs. This is an opt-in storage protocol, not a command
runner: it does not launch checks or turn text in an agent report into proof of success.
Existing runs without the policy retain their previous reporting behavior.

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
redacted before persistence, including secrets split across producer chunks.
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
