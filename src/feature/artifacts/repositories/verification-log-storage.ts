import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FileArtifactStorage } from './artifact-storage.ts';

/** Separate namespace: ordinary artifact list/content/sweep cannot reach daemon logs. */
export class VerificationLogStorage {
  private readonly files: FileArtifactStorage;
  private readonly root: string;
  constructor(root: string) {
    this.root = root;
    this.files = new FileArtifactStorage(root);
  }
  uri(run: string, key: string): string {
    if (![run, key].every((part) => /^[a-zA-Z0-9_-]+$/.test(part)))
      throw new Error('invalid log key');
    return pathToFileURL(join(this.root, run, key)).href;
  }
  entries(run: string): string[] {
    try {
      return readdirSync(join(this.root, run));
    } catch {
      return [];
    }
  }
  async put(run: string, key: string, bytes: Buffer): Promise<string> {
    const uri = await this.files.put(run, key, bytes);
    this.flush(uri);
    return uri;
  }
  async get(uri: string, durable = false): Promise<Buffer | null> {
    const bytes = await this.files.get(uri);
    // A seal may have crashed after rename but before its fsync. A successful lookup
    // used by runs must finish that durability barrier before returning the descriptor.
    if (bytes && durable) this.flush(uri);
    return bytes;
  }
  sweep(keep: Map<string, string[]>): Promise<void> {
    return this.files.sweep(keep);
  }
  private flush(uri: string): void {
    for (const path of [
      fileURLToPath(uri),
      dirname(fileURLToPath(uri)),
      this.root,
      dirname(this.root),
    ]) {
      const fd = openSync(path, 'r');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
  }
}
export function logDigest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
