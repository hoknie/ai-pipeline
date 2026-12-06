import type { VerificationLogScope } from '../../runs/types/index.ts';
import { isDeepStrictEqual } from 'node:util';
import { rejected } from '../../../platform/errors/index.ts';
import type { VerificationLogManifest } from '../repositories/verification-log-manifest.ts';
import type { VerificationLogStorage } from '../repositories/verification-log-storage.ts';

export async function loadVerificationLog(
  storage: VerificationLogStorage,
  scope: VerificationLogScope,
  logRef: string,
): Promise<VerificationLogManifest> {
  try {
    const bytes = await storage.get(storage.uri(scope.runId, logRef), true);
    const manifest = JSON.parse(bytes!.toString()) as VerificationLogManifest;
    if (
      manifest.descriptor.logRef !== logRef ||
      !isDeepStrictEqual(manifest.descriptor.scope, scope)
    ) {
      throw rejected('verification log is not available');
    }
    return manifest;
  } catch {
    throw rejected('verification log is not available');
  }
}

export async function verificationLogGroupSize(
  storage: VerificationLogStorage,
  scope: VerificationLogScope,
  active: Iterable<VerificationLogManifest>,
): Promise<number> {
  const manifests = new Map<string, VerificationLogManifest>();
  for (const key of storage.entries(scope.runId)) {
    if (!/^[a-f0-9-]{36}$/.test(key)) continue;
    try {
      const bytes = await storage.get(storage.uri(scope.runId, key));
      manifests.set(key, JSON.parse(bytes!.toString()) as VerificationLogManifest);
    } catch {
      /* Corrupt manifests are not evidence. */
    }
  }
  for (const manifest of active) manifests.set(manifest.descriptor.logRef, manifest);
  return [...manifests.values()]
    .filter(
      (manifest) =>
        manifest.descriptor.scope.runId === scope.runId &&
        manifest.descriptor.scope.groupId === scope.groupId,
    )
    .reduce(
      (sum, manifest) =>
        sum +
        manifest.descriptor.streams.stdout.storedBytes +
        manifest.descriptor.streams.stderr.storedBytes,
      0,
    );
}
