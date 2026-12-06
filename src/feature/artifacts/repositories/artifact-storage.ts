import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { invalid } from '../../../platform/errors/index.ts';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Where the bytes of step artifacts live. The database keeps only the URI a `put` returned, so a
 * remote storage (`s3:`) can be added next to the file one without changing the schema.
 */
export interface ArtifactStorage {
  /** Whether this storage owns the URI. */
  handles(uri: string): boolean;
  put(runId: string, key: string, bytes: Buffer): Promise<string>;
  /** With scope, require exact ownership and bound the physical read, not just recorded size. */
  get(
    uri: string,
    scope?: { runId: string; key: string; maxBytes: number },
  ): Promise<Buffer | null>;
  remove(uri: string): Promise<void>;
  /** Removes everything that does not belong to `keep` (run id → URIs of its artifacts). */
  sweep(keep: Map<string, string[]>): Promise<void>;
}

/** Artifacts as files: `<root>/<run-id>/<artifact-id>`, URI `file:///…`. */
export class FileArtifactStorage implements ArtifactStorage {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  handles(uri: string): boolean {
    return uri.startsWith('file:');
  }

  async put(runId: string, key: string, bytes: Buffer): Promise<string> {
    if (![runId, key].every((part) => /^[a-zA-Z0-9_-]+$/.test(part)))
      throw invalid('artifacts.storage.scope', 'Invalid artifact storage scope');
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.checkRoot();
    const directory = join(this.root, runId);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory())
      throw invalid('artifacts.storage.scope', 'Artifact directory is not a regular directory');
    const path = join(directory, key);
    const temporary = `${path}.${process.pid}.tmp`;
    const descriptor = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    let renamed = false;
    try {
      writeFileSync(descriptor, bytes);
      renameSync(temporary, path);
      renamed = true;
    } finally {
      closeSync(descriptor);
      if (!renamed) rmSync(temporary, { force: true });
    }
    return pathToFileURL(path).href;
  }

  async get(
    uri: string,
    scope?: { runId: string; key: string; maxBytes: number },
  ): Promise<Buffer | null> {
    const path = this.pathOf(uri);
    if (path === null) return null;
    if (
      scope &&
      (![scope.runId, scope.key].every((part) => /^[a-zA-Z0-9_-]+$/.test(part)) ||
        !Number.isSafeInteger(scope.maxBytes) ||
        scope.maxBytes < 0 ||
        path !== join(this.root, scope.runId, scope.key))
    )
      return null;
    try {
      const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = fstatSync(descriptor);
        if (!info.isFile() || (scope && info.size > scope.maxBytes)) return null;
        if (!scope) return readFileSync(descriptor);
        const bytes = Buffer.alloc(scope.maxBytes + 1);
        let size = 0;
        while (size < bytes.length) {
          const count = readSync(descriptor, bytes, size, bytes.length - size, null);
          if (count === 0) break;
          size += count;
        }
        return size > scope.maxBytes ? null : bytes.subarray(0, size);
      } finally {
        closeSync(descriptor);
      }
    } catch {
      return null;
    }
  }

  async remove(uri: string): Promise<void> {
    const path = this.pathOf(uri);
    if (path !== null) rmSync(path, { force: true });
  }

  async sweep(keep: Map<string, string[]>): Promise<void> {
    let runs: string[];
    try {
      this.checkRoot();
      runs = readdirSync(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const run of runs) {
      const directory = join(this.root, run);
      if (!lstatSync(directory).isDirectory()) {
        // Remove only the link itself, never walk its target even if a keep entry names it.
        rmSync(directory, { force: true });
        continue;
      }
      const uris = keep.get(run);
      if (uris === undefined) {
        rmSync(directory, { recursive: true, force: true });
        continue;
      }
      const kept = new Set(uris.map((uri) => this.pathOf(uri)).filter((path) => path !== null));
      let files: string[];
      try {
        files = readdirSync(directory);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!kept.has(join(directory, file)))
          rmSync(join(directory, file), { recursive: true, force: true });
      }
    }
  }

  /** The path inside the root for a `file:` URI; null for anything else. */
  private pathOf(uri: string): string | null {
    if (!this.handles(uri)) return null;
    try {
      this.checkRoot();
      const path = fileURLToPath(uri);
      const parts = relative(this.root, path).split(sep);
      if (parts.length !== 2 || !parts.every((part) => /^[a-zA-Z0-9_-]+$/.test(part))) return null;
      if (!lstatSync(join(this.root, parts[0]!)).isDirectory()) return null;
      if (!lstatSync(path).isFile()) return null;
      return path;
    } catch {
      return null;
    }
  }

  private checkRoot(): void {
    if (!lstatSync(this.root).isDirectory())
      throw invalid('artifacts.storage.scope', 'Artifact root is not a regular directory');
  }
}

/** Picks the storage that owns the URI; null for an unknown scheme. */
export function artifactStorageFor(
  storages: ArtifactStorage[],
  uri: string,
): ArtifactStorage | null {
  return storages.find((storage) => storage.handles(uri)) ?? null;
}
