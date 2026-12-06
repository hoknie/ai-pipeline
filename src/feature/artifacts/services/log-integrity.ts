import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { rejected } from '../../../platform/errors/index.ts';
import type { VerificationLogManifest } from '../repositories/verification-log-manifest.ts';
import type { VerificationLogDescriptor } from '../../runs/types/index.ts';
import {
  logDigest,
  type VerificationLogStorage,
} from '../repositories/verification-log-storage.ts';
import { loadVerificationLog } from './log-quota.ts';

export async function sealStreamDigest(
  storage: VerificationLogStorage,
  chunks: VerificationLogManifest['chunks']['stdout'],
): Promise<string> {
  const hash = createHash('sha256');
  for (const chunk of chunks) {
    const bytes = await storage.get(chunk.uri);
    if (!bytes || logDigest(bytes) !== chunk.digest)
      throw rejected('verification log is not available');
    hash.update(bytes);
  }
  return hash.digest('hex');
}

export async function verifyProtectedLog(
  storage: VerificationLogStorage,
  descriptor: VerificationLogDescriptor,
): Promise<boolean> {
  try {
    const manifest = await loadVerificationLog(storage, descriptor.scope, descriptor.logRef);
    if (!isDeepStrictEqual(manifest.descriptor, descriptor)) return false;
    for (const stream of ['stdout', 'stderr'] as const) {
      const hash = createHash('sha256');
      let size = 0;
      for (const chunk of manifest.chunks[stream]) {
        const bytes = await storage.get(chunk.uri);
        if (!bytes || bytes.length !== chunk.size || logDigest(bytes) !== chunk.digest)
          return false;
        hash.update(bytes);
        size += bytes.length;
      }
      if (
        size !== descriptor.streams[stream].storedBytes ||
        hash.digest('hex') !== descriptor.streams[stream].digest
      )
        return false;
    }
    return descriptor.complete;
  } catch {
    return false;
  }
}

export async function verifiedLogDescriptor(
  storage: VerificationLogStorage,
  source: VerificationLogDescriptor,
): Promise<VerificationLogDescriptor> {
  const descriptor = structuredClone(source);
  if (descriptor.complete && !(await verifyProtectedLog(storage, descriptor))) {
    descriptor.complete = false;
    descriptor.losses.push('integrity-unavailable');
  }
  return descriptor;
}
