import type { StepInput } from '../step-input.ts';
import type { ContinuationEnvelope } from './continuation.ts';
import {
  continuationContentRevision,
  continuationRenderRevision,
} from './continuation-revision.ts';

export const CONTINUATION_BUDGET = 32 * 1024;

function bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function continuationManifest(envelope: ContinuationEnvelope, budget: number) {
  const sources = mandatorySources(envelope, budget);
  return {
    complete: false,
    requiredRead:
      'Read omitted mandatory sources verbatim through scoped swarm_run_show pages before acting: pass each address as source with history run/group/page_bytes. Compare the full renderRevision including contentRevision and each listed source contentRevision; on mismatch report changed/unavailable sources and do not substitute the new text. When sourcePage is incomplete, use sourcePage.next.source then nextCursor until complete to enumerate matching sources, including omitted addresses. If unavailable, report the missing source; do not infer constraints or positional answers. Check output uses swarm_check_read_output, never a rerun.',
    history: {
      page_bytes: 16384,
      tool: 'swarm_run_show',
      run: envelope.provenance.run,
      group: envelope.provenance.group,
    },
    renderRevision: continuationRenderRevision(envelope),
    mandatorySources: sources.addresses,
    sourcePage: sources.page,
    sourceCounts: {} as Record<string, number>,
    includedCounts: {} as Record<string, number>,
    factsOmitted: false,
    factualSources: envelope.facts
      ? {
          tree: {
            base: envelope.facts.tree.base,
            digest: envelope.facts.tree.digest,
            changedPathCount: envelope.facts.tree.changedPaths.length,
            complete: envelope.facts.tree.complete,
            reload:
              'Historical path observations are not retained. Reconstruct with the same verification snapshot rules (including workspace.include), relative to base, and compare the resulting digest. Only an identical digest (non-null, complete observation) reconstructs this observation. If the tree or rules changed or the digest is unavailable, the prior paths are unavailable: report that explicitly, never substitute current paths. This digest is not check evidence.',
          },
          checks: {
            count: envelope.facts.checks.length,
            reload:
              'Read scoped swarm_run_show receipt records, then swarm_check_status and swarm_check_read_output by receiptId. Previous-attempt reads are allowed only in this run/group. Never rerun to read.',
          },
        }
      : null,
    advisoryOmitted: false,
  };
}

/** The address list is itself bounded; history pages carry every source's address and text. */
function mandatorySources(envelope: ContinuationEnvelope, budget: number) {
  const revision = continuationRenderRevision(envelope).contentRevision;
  const all = envelope.records.flatMap((record, index) =>
    record.authority === 'canonical'
      ? [
          {
            index,
            kind: record.kind,
            source: record.source,
            range: { start: 0, end: bytes(record.value) },
            contentRevision: continuationContentRevision(record.value),
            address: {
              afterSeq: envelope.provenance.afterSeq,
              revision,
              index,
            },
            encoding: 'JSON UTF-8',
            included: false,
          },
        ]
      : [],
  );
  const addresses: typeof all = [];
  let size = 2;
  for (const address of all) {
    size += bytes(address) + 1;
    if (size > Math.floor(budget / 4)) break;
    addresses.push(address);
  }
  return {
    addresses,
    page: {
      count: all.length,
      range: { start: 0, end: addresses.length },
      complete: addresses.length === all.length,
      next:
        addresses.length === all.length
          ? null
          : {
              sourceIndex: all[addresses.length]!.index,
              tool: 'swarm_run_show',
              source: {
                afterSeq: envelope.provenance.afterSeq,
                revision,
                index: all[addresses.length]!.index,
              },
              required:
                'Start scoped history with this source address; follow nextCursor. Read continuation records matching renderRevision from sourceIndex onward before acting. Unavailable revision is an explicit loss, not permission to substitute current text.',
            },
    },
  };
}

/** Whole records only. Omission is explicit and never authorizes acting on a paraphrase. */
export function boundedContinuation(
  envelope: ContinuationEnvelope,
  checkpoint?: StepInput['checkpoint'],
  budget = CONTINUATION_BUDGET,
) {
  const manifest = continuationManifest(envelope, budget);
  for (const record of envelope.records)
    manifest.sourceCounts[record.kind] = (manifest.sourceCounts[record.kind] ?? 0) + 1;
  const result = {
    version: envelope.version,
    provenance: continuationRenderRevision(envelope),
    manifest,
    records: [] as ContinuationEnvelope['records'],
    facts: undefined as ContinuationEnvelope['facts'],
    advisory: undefined as StepInput['checkpoint'],
  };
  if (bytes(result) > budget) throw new Error('Continuation budget cannot hold its manifest');
  // Exact diagnostics/check identities outrank potentially huge path lists and model notes.
  const priority = envelope.records.filter((r) => r.kind !== 'handoff');
  const handoffs = envelope.records.filter((r) => r.kind === 'handoff');
  if (envelope.facts) {
    appendFacts(result, envelope.facts, budget);
  }
  for (const record of priority) append(record);
  if (result.facts && envelope.facts) appendPaths(result, envelope.facts, budget);
  for (const record of handoffs) append(record);
  if (checkpoint) {
    result.advisory = checkpoint;
    if (bytes(result) > budget - 128) {
      result.advisory = undefined;
      manifest.advisoryOmitted = true;
    }
  }
  manifest.complete =
    envelope.records.length === result.records.length &&
    !manifest.factsOmitted &&
    manifest.sourcePage.complete;
  return result;

  function append(record: ContinuationEnvelope['records'][number]) {
    result.records.push(record);
    manifest.includedCounts[record.kind] = (manifest.includedCounts[record.kind] ?? 0) + 1;
    // Reserve a small margin for flags/counts changing during the remaining pass.
    if (bytes(result) > budget - 128) {
      result.records.pop();
      manifest.includedCounts[record.kind] = manifest.includedCounts[record.kind]! - 1;
    } else {
      const address = manifest.mandatorySources.find(
        (source) => source.index === envelope.records.indexOf(record),
      );
      if (address) address.included = true;
    }
  }
}

function appendFacts(
  result: {
    facts: ContinuationEnvelope['facts'];
    manifest: ReturnType<typeof continuationManifest>;
  },
  facts: NonNullable<ContinuationEnvelope['facts']>,
  budget: number,
) {
  result.facts = { tree: { ...facts.tree, changedPaths: [] }, checks: [] };
  if (bytes(result) > budget - 128) {
    result.facts = undefined;
    result.manifest.factsOmitted = true;
    return;
  }
  for (const check of facts.checks) {
    result.facts.checks.push(check);
    if (bytes(result) > budget - 128) {
      result.facts.checks.pop();
      result.manifest.factsOmitted = true;
    }
  }
}

function appendPaths(
  result: {
    facts: ContinuationEnvelope['facts'];
    manifest: ReturnType<typeof continuationManifest>;
  },
  facts: NonNullable<ContinuationEnvelope['facts']>,
  budget: number,
) {
  if (!result.facts) return;
  result.facts.tree.changedPaths = facts.tree.changedPaths;
  if (bytes(result) > budget - 128) {
    result.facts.tree.changedPaths = [];
    result.facts.tree.complete = false;
    result.manifest.factsOmitted = true;
  }
}

export function continuationMessage(input: StepInput): string {
  return (
    '## Continuation envelope (daemon facts; model notes are advisory)\n' +
    JSON.stringify(boundedContinuation(input.continuationEnvelope!, input.checkpoint))
  );
}
