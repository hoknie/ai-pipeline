import { randomUUID } from 'node:crypto';
import { rejected } from '../../../platform/errors/index.ts';
import {
  VERIFICATION_LOG_PAGE_MAX,
  verificationLogLosses,
  type VerificationLogDescriptor,
  type VerificationLogScope,
  type VerificationLogStream,
  type VerificationLogPage,
} from '../../runs/types/index.ts';
import { VerificationLogStorage, logDigest } from '../repositories/verification-log-storage.ts';
import type { VerificationLogManifest } from '../repositories/verification-log-manifest.ts';
import { LogRedactor } from './log-redaction.ts';
import { verificationLogGroupSize, loadVerificationLog } from './log-quota.ts';
import { sweepVerificationLogs } from './log-retention.ts';
import { sealStreamDigest, verifyProtectedLog } from './log-integrity.ts';

interface Pending {
  manifest: VerificationLogManifest;
  redactors: Record<VerificationLogStream, LogRedactor>;
  safe: boolean;
  closed: boolean;
}
export interface VerificationLogsDependencies {
  storage: VerificationLogStorage;
  authorize: (subject: string, scope: VerificationLogScope) => boolean | Promise<boolean>;
  objectQuota?: number;
  groupQuota?: number;
  /** Bound filesystem and manifest overhead independently of retained byte count. */
  chunkQuota?: number;
}
const streams = ['stdout', 'stderr'] as const;
const unavailable = () => rejected('verification log is not available');

/** Trusted writer with separately authorized reads; never an ordinary artifact publication. */
export class VerificationLogsService {
  private readonly dependencies: VerificationLogsDependencies;
  private readonly pending = new Map<string, Pending>();
  private readonly sealed = new Map<string, VerificationLogManifest>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(dependencies: VerificationLogsDependencies) {
    this.dependencies = dependencies;
  }

  async begin(
    scope: VerificationLogScope,
    options: {
      secrets: readonly string[];
      redactionSafe: boolean;
    },
  ): Promise<string> {
    const logRef = randomUUID();
    // Validate the only scope component used in a filesystem path before accepting bytes.
    this.dependencies.storage.uri(scope.runId, logRef);
    const info = () => ({ receivedBytes: 0, storedBytes: 0, digest: logDigest(Buffer.alloc(0)) });
    this.pending.set(logRef, {
      manifest: {
        descriptor: {
          v: 1,
          logRef,
          scope: structuredClone(scope),
          streams: { stdout: info(), stderr: info() },
          complete: false,
          losses: [],
        },
        chunks: { stdout: [], stderr: [] },
      },
      redactors: {
        stdout: new LogRedactor(options.secrets),
        stderr: new LogRedactor(options.secrets),
      },
      safe: options.redactionSafe,
      closed: false,
    });
    return logRef;
  }

  async append(logRef: string, stream: VerificationLogStream, bytes: Uint8Array): Promise<void> {
    const copy = Buffer.from(bytes);
    return this.serial(() => this.writeAppend(logRef, stream, copy));
  }
  private async writeAppend(
    logRef: string,
    stream: VerificationLogStream,
    bytes: Uint8Array,
  ): Promise<void> {
    const pending = this.pending.get(logRef);
    if (!pending || pending.closed || !streams.includes(stream)) throw unavailable();
    pending.manifest.descriptor.streams[stream].receivedBytes += bytes.byteLength;
    // Bound temporary redaction memory even when the producer supplies a huge chunk.
    for (let offset = 0; offset < bytes.length; offset += VERIFICATION_LOG_PAGE_MAX) {
      const part = bytes.subarray(offset, offset + VERIFICATION_LOG_PAGE_MAX);
      await this.safeStore(
        pending,
        stream,
        pending.safe ? pending.redactors[stream].push(part) : Buffer.alloc(0),
      );
    }
  }

  async seal(
    logRef: string,
    losses: readonly string[] = [],
    observationNonce?: string,
  ): Promise<VerificationLogDescriptor> {
    const safeLosses = verificationLogLosses(losses);
    return this.serial(() => this.sealLog(logRef, safeLosses, observationNonce));
  }
  private async sealLog(
    logRef: string,
    losses: readonly string[],
    observationNonce?: string,
  ): Promise<VerificationLogDescriptor> {
    const previous = this.sealed.get(logRef);
    if (previous) return structuredClone(previous.descriptor);
    const pending = this.pending.get(logRef);
    if (!pending) throw unavailable();
    if (pending.closed) {
      try {
        const published = await this.load(pending.manifest.descriptor.scope, logRef);
        this.sealed.set(logRef, published);
        this.pending.delete(logRef);
        return structuredClone(published.descriptor);
      } catch {
        /* A failure before publication can retry the seal, never append. */
      }
    }
    pending.closed = true;
    const { manifest } = pending;
    for (const stream of streams) {
      await this.safeStore(
        pending,
        stream,
        pending.safe ? pending.redactors[stream].push(Buffer.alloc(0), true) : Buffer.alloc(0),
      );
      manifest.descriptor.streams[stream].digest = await sealStreamDigest(
        this.dependencies.storage,
        manifest.chunks[stream],
      );
    }
    manifest.descriptor.losses = [
      ...new Set([
        ...manifest.descriptor.losses,
        ...losses,
        ...(!pending.safe ? ['redaction-unsafe'] : []),
      ]),
    ];
    manifest.descriptor.complete = manifest.descriptor.losses.length === 0;
    if (observationNonce !== undefined) manifest.descriptor.observationNonce = observationNonce;
    await this.dependencies.storage.put(
      manifest.descriptor.scope.runId,
      logRef,
      Buffer.from(JSON.stringify(manifest)),
    );
    this.sealed.set(logRef, structuredClone(manifest));
    this.pending.delete(logRef);
    return structuredClone(manifest.descriptor);
  }

  async verify(descriptor: VerificationLogDescriptor): Promise<boolean> {
    return verifyProtectedLog(this.dependencies.storage, descriptor);
  }

  async metadata(
    subject: string,
    scope: VerificationLogScope,
    logRef: string,
  ): Promise<VerificationLogDescriptor> {
    await this.authorize(subject, scope);
    const descriptor = structuredClone((await this.load(scope, logRef)).descriptor);
    if (descriptor.complete && !(await this.verify(descriptor))) {
      descriptor.complete = false;
      descriptor.losses.push('integrity-unavailable');
    }
    return descriptor;
  }

  /** Daemon-only: transports must use metadata/page, which always authorize. */
  async inspect(scope: VerificationLogScope, logRef: string): Promise<VerificationLogDescriptor> {
    return structuredClone((await this.load(scope, logRef)).descriptor);
  }

  async page(
    subject: string,
    scope: VerificationLogScope,
    logRef: string,
    stream: VerificationLogStream,
    offset: number,
    limit: number,
  ): Promise<VerificationLogPage> {
    await this.authorize(subject, scope);
    if (
      !streams.includes(stream) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > VERIFICATION_LOG_PAGE_MAX
    )
      throw rejected('invalid log range');
    const manifest = await this.load(scope, logRef);
    const size = manifest.descriptor.streams[stream].storedBytes;
    if (offset > size) throw rejected('invalid log range');
    const parts: Buffer[] = [];
    let position = 0;
    const end = Math.min(size, offset + limit);
    for (const chunk of manifest.chunks[stream]) {
      if (position < end && position + chunk.size > offset) {
        const bytes = await this.dependencies.storage.get(chunk.uri);
        if (!bytes || bytes.length !== chunk.size || logDigest(bytes) !== chunk.digest)
          throw unavailable();
        parts.push(bytes.subarray(Math.max(0, offset - position), end - position));
      }
      position += chunk.size;
    }
    return {
      logRef,
      stream,
      offset,
      nextOffset: end,
      eof: end === size,
      base64: Buffer.concat(parts).toString('base64'),
      complete: manifest.descriptor.complete,
      losses: [...manifest.descriptor.losses],
    };
  }

  /** Preserve every sealed log of a live run, plus chunks of active writers. */
  async sweep(runIds: readonly string[], reachableLogRefs?: readonly string[]): Promise<void> {
    return this.serial(() =>
      this.sweepLogs([...runIds], reachableLogRefs && [...reachableLogRefs]),
    );
  }
  private async sweepLogs(
    runIds: readonly string[],
    reachableLogRefs?: readonly string[],
  ): Promise<void> {
    await sweepVerificationLogs(
      this.dependencies.storage,
      runIds,
      [...this.pending.values()].map((value) => value.manifest),
      reachableLogRefs,
    );
    const keep = new Set(runIds);
    for (const [id, pending] of this.pending)
      if (!keep.has(pending.manifest.descriptor.scope.runId)) this.pending.delete(id);
    for (const [id, manifest] of this.sealed)
      if (
        !keep.has(manifest.descriptor.scope.runId) ||
        (reachableLogRefs && !reachableLogRefs.includes(id))
      )
        this.sealed.delete(id);
  }

  private async authorize(subject: string, scope: VerificationLogScope): Promise<void> {
    if (!(await this.dependencies.authorize(subject, scope))) throw unavailable();
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }
  private load = (scope: VerificationLogScope, logRef: string) =>
    loadVerificationLog(this.dependencies.storage, scope, logRef);
  private async store(
    pending: Pending,
    stream: VerificationLogStream,
    bytes: Buffer,
  ): Promise<void> {
    const { descriptor, chunks } = pending.manifest;
    if (!bytes.length) return;
    if (chunks.stdout.length + chunks.stderr.length >= (this.dependencies.chunkQuota ?? 1024)) {
      if (!descriptor.losses.includes('overflow')) descriptor.losses.push('overflow');
      return;
    }
    const objectSize = streams.reduce((sum, name) => sum + descriptor.streams[name].storedBytes, 0);
    const groupSize = await verificationLogGroupSize(
      this.dependencies.storage,
      descriptor.scope,
      [...this.pending.values()].map((value) => value.manifest),
    );
    const available = Math.max(
      0,
      Math.min(
        (this.dependencies.objectQuota ?? 8 * 1024 * 1024) - objectSize,
        (this.dependencies.groupQuota ?? 64 * 1024 * 1024) - groupSize,
        ((this.dependencies.chunkQuota ?? 1024) - chunks.stdout.length - chunks.stderr.length) *
          VERIFICATION_LOG_PAGE_MAX,
      ),
    );
    if (bytes.length > available && !descriptor.losses.includes('overflow'))
      descriptor.losses.push('overflow');
    const prefix = bytes.subarray(0, available);
    for (let offset = 0; offset < prefix.length; offset += VERIFICATION_LOG_PAGE_MAX) {
      const part = prefix.subarray(offset, offset + VERIFICATION_LOG_PAGE_MAX);
      const uri = await this.dependencies.storage.put(
        descriptor.scope.runId,
        `${descriptor.logRef}_${stream}_${chunks[stream].length}`,
        part,
      );
      chunks[stream].push({ uri, size: part.length, digest: logDigest(part) });
      descriptor.streams[stream].storedBytes += part.length;
    }
  }
  private async safeStore(
    pending: Pending,
    stream: VerificationLogStream,
    bytes: Buffer,
  ): Promise<void> {
    try {
      await this.store(pending, stream, bytes);
    } catch (error) {
      if (!pending.manifest.descriptor.losses.includes('stream-loss'))
        pending.manifest.descriptor.losses.push('stream-loss');
      throw error;
    }
  }
}
