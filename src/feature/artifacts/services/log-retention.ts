import type { VerificationLogManifest } from '../repositories/verification-log-manifest.ts';
import type { VerificationLogStorage } from '../repositories/verification-log-storage.ts';

export async function sweepVerificationLogs(
  storage: VerificationLogStorage,
  runIds: readonly string[],
  active: Iterable<VerificationLogManifest>,
  reachableLogRefs?: readonly string[],
): Promise<void> {
  const keep = new Map<string, string[]>();
  const pending = [...active];
  const reachable =
    reachableLogRefs &&
    new Set([...reachableLogRefs, ...pending.map((manifest) => manifest.descriptor.logRef)]);
  for (const runId of runIds) {
    const uris: string[] = [];
    const entries = storage.entries(runId);
    let uncertain = false;
    for (const key of entries) {
      if (!/^[a-f0-9-]{36}$/.test(key)) continue;
      if (reachable && !reachable.has(key)) continue;
      try {
        const bytes = await storage.get(storage.uri(runId, key));
        const manifest = JSON.parse(bytes!.toString()) as VerificationLogManifest;
        uris.push(
          storage.uri(runId, key),
          ...['stdout', 'stderr'].flatMap((stream) =>
            manifest.chunks[stream as 'stdout' | 'stderr'].map((chunk) => chunk.uri),
          ),
        );
      } catch {
        // A transient read/parse failure cannot prove these chunks are unreachable.
        uncertain = true;
      }
    }
    for (const manifest of pending)
      if (manifest.descriptor.scope.runId === runId) {
        uris.push(
          ...manifest.chunks.stdout.map((chunk) => chunk.uri),
          ...manifest.chunks.stderr.map((chunk) => chunk.uri),
        );
      }
    keep.set(
      runId,
      uncertain
        ? entries.map((key) => new URL(encodeURIComponent(key), storage.uri(runId, '_')).href)
        : uris,
    );
  }
  await storage.sweep(keep);
}
