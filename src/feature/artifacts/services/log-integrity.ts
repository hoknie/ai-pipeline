import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { rejected } from '../../../platform/errors/index.ts';
import type { VerificationLogManifest } from '../repositories/verification-log-manifest.ts';
import type {
  VerificationLogDescriptor,
  VerificationLogPage,
  VerificationLogStream,
} from '../../runs/types/index.ts';
import {
  logDigest,
  type VerificationLogStorage,
} from '../repositories/verification-log-storage.ts';
import { loadVerificationLog } from './log-quota.ts';

/** Read only verified chunks intersecting the requested byte range. */
async function readLogRange(
  storage: VerificationLogStorage,
  chunks: VerificationLogManifest['chunks']['stdout'],
  offset: number,
  end: number,
): Promise<string> {
  const parts: Buffer[] = [];
  let position = 0;
  for (const chunk of chunks) {
    if (position < end && position + chunk.size > offset) {
      const bytes = await storage.get(chunk.uri);
      if (!bytes || bytes.length !== chunk.size || logDigest(bytes) !== chunk.digest)
        throw rejected('verification log is not available');
      parts.push(bytes.subarray(Math.max(0, offset - position), end - position));
    }
    position += chunk.size;
  }
  return Buffer.concat(parts).toString('base64');
}

export async function readVerificationLogPage(
  storage: VerificationLogStorage,
  manifest: VerificationLogManifest,
  stream: VerificationLogStream,
  offset: number,
  limit: number,
): Promise<VerificationLogPage> {
  const size = manifest.descriptor.streams[stream].storedBytes;
  if (offset > size) throw rejected('invalid log range');
  const end = Math.min(size, offset + limit);
  const base64 = await readLogRange(storage, manifest.chunks[stream], offset, end);
  const descriptor = await verifiedLogDescriptor(storage, manifest.descriptor);
  return {
    logRef: descriptor.logRef,
    stream,
    offset,
    nextOffset: end,
    eof: end === size,
    base64,
    complete: descriptor.complete,
    losses: descriptor.losses,
  };
}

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
